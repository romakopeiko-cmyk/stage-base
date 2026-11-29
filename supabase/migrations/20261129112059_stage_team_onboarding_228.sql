
begin;

alter table public.user_invitations
  add column delivery_state text check(delivery_state in ('not_sent','sending','sent','failed')),
  add column delivery_error text,
  add column delivery_started_at timestamptz,
  add column invitation_attempt uuid,
  add column password_snapshot bytea,
  add column archived_at timestamptz;
alter table public.user_invitations alter column delivery_state set default 'not_sent';
alter table public.profiles add column team_removed_at timestamptz;
grant select (is_active) on public.profiles to authenticated;

create function stage_operations.team_lead_admin(actor uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select stage_operations.invitation_access(actor,'team.permissions')
    and stage_operations.invitation_access(actor,'team.invite')
    and exists(select 1 from public.profiles p join public.roles r on r.id=p.role_id
      where p.id=actor and r.code in ('executive_producer','creative_producer'))
$$;

create function stage_operations.invitation_admin_allowed(actor uuid, invitation jsonb) returns boolean
language sql stable security definer set search_path='' as $$
  select coalesce(invitation->'admin'='true'::jsonb,false) and stage_operations.team_lead_admin(actor)
$$;
revoke execute on function stage_operations.team_lead_admin(uuid),
  stage_operations.invitation_admin_allowed(uuid,jsonb) from public,anon,authenticated;

create or replace function stage_operations.catalog_permission_delegable(p_code text)
returns boolean language sql immutable security invoker set search_path = ''
as $$
  select p_code in ('assets.view','assets.create','assets.edit','assets.photos','assets.documents','assets.qr_print',
    'reservations.create','reservations.view','shows.view','warehouses.view',
    'shows.create','shows.edit','warehouses.create','warehouses.edit',
    'inventory.view','inventory.create','inventory.perform','inventory.complete',
    'repairs.view','repairs.create','repairs.manage','repairs.complete','inspections.perform')
$$;
create function public.stage_v2_prepare_invitation(
  p_email text,p_name text,p_phone text,p_job text,p_actions text[],p_shows uuid[],p_warehouses uuid[],p_full boolean,p_admin boolean
) returns uuid language plpgsql security definer set search_path=''
as $$
declare
  actor uuid:=auth.uid();
  invitation uuid;
  normalized_email text:=lower(btrim(p_email));
  selected_role uuid;
  permissions text[]:=coalesce(p_actions,'{}');
begin
  if not stage_operations.invitation_access(actor,'team.invite')
    or not stage_operations.invitation_access(actor,'team.permissions') then raise insufficient_privilege; end if;
  if coalesce(length(normalized_email),0) not between 3 and 254
    or normalized_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'
    or coalesce(length(btrim(p_name)),0) not between 1 and 120
    or length(coalesce(p_job,''))>120
    or (nullif(btrim(p_phone),'') is not null and
      (length(p_phone)>40 or p_phone !~ '^[+0-9][0-9 ().-]*$' or length(regexp_replace(p_phone,'[^0-9]','','g')) not between 7 and 15))
    or cardinality(permissions)>40 or p_full is null or p_admin is null then raise invalid_parameter_value; end if;
  if p_admin and not stage_operations.team_lead_admin(actor) then raise insufficient_privilege; end if;
  if p_full then
    select coalesce(array_agg(code order by code),'{}') into permissions from public.permissions
    where stage_operations.catalog_permission_delegable(code) and stage_operations.invitation_access(actor,code);
  end if;
  if exists(select 1 from unnest(permissions) code where code is null or
    not stage_operations.catalog_permission_delegable(code)
    or not stage_operations.invitation_access(actor,code)) then raise insufficient_privilege; end if;
  if exists(select 1 from unnest(p_shows) id where id is null or not exists(select 1 from public.shows s where s.id=id) or not public.has_show_access(id))
    or exists(select 1 from unnest(p_warehouses) id where id is null or not exists(select 1 from public.warehouses w where w.id=id) or not public.has_warehouse_access(id)) then raise insufficient_privilege; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(normalized_email,90210));
  if exists(select 1 from auth.users u join public.profiles p on p.id=u.id where lower(u.email)=normalized_email)
    or exists(select 1 from public.user_invitations i where lower(i.email)=normalized_email and status='pending' and expires_at>now()) then
    raise exception 'Для цієї адреси вже є профіль або активне запрошення' using errcode='23505';
  end if;
  select id into strict selected_role from public.roles where code='employee';
  insert into public.user_invitations(email,role_id,invited_by,status,expires_at,onboarding)
    values(normalized_email,selected_role,actor,'pending',now()+interval '7 days',
      jsonb_build_object('name',btrim(p_name),'job',nullif(btrim(p_job),''),'phone',nullif(btrim(p_phone),''),
        'actions',permissions,'admin',p_admin,
        'shows',coalesce(p_shows,array(select id from public.shows where public.has_show_access(id))),
        'warehouses',coalesce(p_warehouses,array(select id from public.warehouses where public.has_warehouse_access(id)))))
    returning id into invitation;
  insert into public.audit_log(actor_id,action_type,entity_type,entity_id,description)
  values(actor,'team_invitation_created','invitation',invitation,'Створено запрошення');
  return invitation;
end;
$$;
create function stage_operations.claim_team_invitation(p_attempt uuid)
returns boolean language plpgsql security definer set search_path=''
as $$
declare
  actor uuid:=auth.uid();
  email_address text;
  password_fingerprint bytea;
  invite public.user_invitations%rowtype;
begin
  select lower(email),sha256(convert_to(coalesce(encrypted_password,''),'UTF8'))
  into email_address,password_fingerprint from auth.users where id=actor and email_confirmed_at is not null
    and (p_attempt is null or nullif(encrypted_password,'') is not null);
  if email_address is null or exists(select 1 from public.profiles where id=actor) then return false; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(email_address,90210));
  select * into invite from public.user_invitations where lower(email)=email_address
    and status='pending' and expires_at>now() and onboarding is not null
    and (delivery_state is null and p_attempt is null
      or delivery_state='sent' and invitation_attempt=p_attempt and password_snapshot<>password_fingerprint)
    order by created_at desc limit 1 for update;
  if not found or not stage_operations.invitation_access(invite.invited_by,'team.invite')
    or not stage_operations.invitation_access(invite.invited_by,'team.permissions')
    or not exists(select 1 from public.roles where id=invite.role_id and code='employee') then return false; end if;
  insert into public.profiles(id,full_name,role_id,is_admin,is_active,job_title,contact_phone)
    values(actor,invite.onboarding->>'name',invite.role_id,
      stage_operations.invitation_admin_allowed(invite.invited_by, invite.onboarding),true,invite.onboarding->>'job',invite.onboarding->>'phone')
    on conflict(id) do nothing;
  if not found then return false; end if;
  insert into public.user_permissions(user_id,permission_id,is_allowed,granted_by)
    select actor,p.id,(invite.onboarding->'actions') ? p.code
      and stage_operations.catalog_permission_delegable(p.code)
      and stage_operations.invitation_access(invite.invited_by,p.code)
      or (p.code in ('team.invite','team.permissions') and stage_operations.invitation_admin_allowed(invite.invited_by, invite.onboarding)),
      invite.invited_by
    from public.permissions p;
  insert into public.user_show_access(user_id,show_id,granted_by)
    select actor,s.id,invite.invited_by from public.shows s where (invite.onboarding->'shows') ? s.id::text
      and exists(select 1 from public.profiles p join public.roles r on r.id=p.role_id
        where p.id=invite.invited_by and p.is_active and
          (r.code in ('executive_producer','creative_producer','director','finance_director','warehouse_manager')
           or exists(select 1 from public.user_show_access scope where scope.user_id=p.id and scope.show_id=s.id)));
  insert into public.user_warehouse_access(user_id,warehouse_id,granted_by)
    select actor,w.id,invite.invited_by from public.warehouses w where (invite.onboarding->'warehouses') ? w.id::text
      and exists(select 1 from public.profiles p join public.roles r on r.id=p.role_id
        where p.id=invite.invited_by and p.is_active and
          (r.code in ('executive_producer','creative_producer','director','finance_director','warehouse_manager')
           or exists(select 1 from public.user_warehouse_access scope where scope.user_id=p.id and scope.warehouse_id=w.id)));
  update public.user_invitations set status='accepted',accepted_at=now() where id=invite.id;
  return true;
end;
$$;
create or replace function public.stage_v1_invitation_options()
returns jsonb language plpgsql stable security definer set search_path=''
as $$
begin
  if not stage_operations.invitation_access(auth.uid(),'team.invite')
    or not stage_operations.invitation_access(auth.uid(),'team.permissions') then raise insufficient_privilege; end if;
  return jsonb_build_object(
    'can_delegate_admin',stage_operations.team_lead_admin(auth.uid()),
    'permissions', (select coalesce(jsonb_agg(jsonb_build_object('code',code,'name',name) order by name),'[]')
      from public.permissions where stage_operations.catalog_permission_delegable(code)
        and stage_operations.invitation_access(auth.uid(),code)),
    'shows',(select coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name) order by name),'[]')
      from public.shows where public.has_show_access(id)),
    'warehouses',(select coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name) order by name),'[]')
      from public.warehouses where public.has_warehouse_access(id)),
    'invitations',(select coalesce(jsonb_agg(to_jsonb(i) order by i.expires_at desc),'[]')
      from (select id,email,status,expires_at,delivery_state,delivery_error,archived_at from public.user_invitations where (invited_by=auth.uid() or stage_operations.team_lead_admin(auth.uid())) and onboarding is not null order by created_at desc limit 50) i)
  );
end;
$$;

create or replace function public.stage_v1_claim_invitation() returns boolean
language sql security definer set search_path='' as $$
  select stage_operations.claim_team_invitation(null)
$$;
create function public.stage_v2_claim_invitation(p_attempt uuid) returns boolean
language sql security definer set search_path='' as $$
  select p_attempt is not null and stage_operations.claim_team_invitation(p_attempt)
$$;
create function public.stage_v2_password_setup_allowed(p_attempt uuid) returns boolean
language plpgsql security definer set search_path='' as $$
declare invitation_id uuid; fingerprint bytea;
begin
  select i.id,sha256(convert_to(coalesce(u.encrypted_password,''),'UTF8')) into invitation_id,fingerprint
  from auth.users u join public.user_invitations i on lower(i.email)=lower(u.email)
  where u.id=(select auth.uid()) and u.email_confirmed_at is not null and i.status='pending' and i.archived_at is null
    and i.expires_at>now() and i.onboarding is not null
    and (p_attempt is null and i.delivery_state is null or i.invitation_attempt=p_attempt and i.delivery_state='sent')
    and stage_operations.invitation_access(i.invited_by,'team.invite')
    and stage_operations.invitation_access(i.invited_by,'team.permissions')
  order by i.created_at desc limit 1 for update of i;
  if not found then return false; end if;
  if p_attempt is not null then
    update public.user_invitations set password_snapshot=fingerprint where id=invitation_id and password_snapshot is null;
  end if;
  return true;
end $$;

-- Only the Edge Function can begin or finish delivery. Its authenticated caller
-- is rechecked here, so possessing a draft UUID does not authorize sending it.
create function public.stage_v2_start_invite_delivery(p_id uuid,p_actor uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare i public.user_invitations%rowtype; key text; attempt uuid:=gen_random_uuid();
begin
  if not stage_operations.invitation_access(p_actor,'team.invite')
    or not stage_operations.invitation_access(p_actor,'team.permissions') then raise insufficient_privilege; end if;
  select lower(email) into key from public.user_invitations where id=p_id;
  if not found then raise insufficient_privilege; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(key,90210));
  select * into i from public.user_invitations where id=p_id for update;
  if i.status<>'pending' or i.archived_at is not null or i.onboarding is null
    or not (i.invited_by=p_actor or stage_operations.team_lead_admin(p_actor))
    or not stage_operations.invitation_access(i.invited_by,'team.permissions')
    or not stage_operations.invitation_access(i.invited_by,'team.invite') then raise insufficient_privilege; end if;
  if (i.delivery_state='sending' and i.delivery_started_at>now()-interval '2 minutes')
    or exists(select 1 from auth.users u join public.profiles p on p.id=u.id where lower(u.email)=key)
    or exists(select 1 from public.user_invitations n where n.id<>p_id and lower(n.email)=key
      and n.status='pending' and n.expires_at>now()) then raise unique_violation; end if;
  update public.user_invitations set delivery_state='sending',delivery_error=null,invitation_attempt=attempt,password_snapshot=null,
    delivery_started_at=now(),expires_at=now()+interval '7 days' where id=p_id;
  return jsonb_build_object('attempt',attempt,'email',key,'name',i.onboarding->>'name',
    'confirmed',exists(select 1 from auth.users where lower(email)=key and email_confirmed_at is not null));
end $$;

create function public.stage_v2_finish_invite_delivery(p_id uuid,p_attempt uuid,p_error text) returns boolean
language plpgsql security definer set search_path='' as $$
declare i public.user_invitations%rowtype;
begin
  if p_error is not null and p_error not in ('rate_limit','address_restricted','already_registered','mail_unavailable')
    then raise invalid_parameter_value; end if;
  update public.user_invitations set delivery_state=case when p_error is null then 'sent' else 'failed' end,delivery_error=p_error
  where id=p_id and invitation_attempt=p_attempt and status='pending' and delivery_state='sending'
  returning * into i;
  if not found then return false; end if;
  insert into public.audit_log(actor_id,action_type,entity_type,entity_id,description,new_values)
  values(i.invited_by,'team_invitation_delivery','invitation',i.id,'Оновлено статус надсилання запрошення',
    jsonb_build_object('delivery',i.delivery_state,'reason',p_error));
  return true;
end $$;

create function public.stage_v2_archive_invitation(p_id uuid,p_hide boolean) returns void
language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); key text; i public.user_invitations%rowtype;
begin
  if p_hide is null or not stage_operations.invitation_access(actor,'team.invite')
    or not stage_operations.invitation_access(actor,'team.permissions') then raise insufficient_privilege; end if;
  select lower(email) into key from public.user_invitations where id=p_id
    and onboarding is not null and (invited_by=actor or stage_operations.team_lead_admin(actor));
  if not found then raise insufficient_privilege; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(key,90210));
  select * into i from public.user_invitations where id=p_id for update;
  if not p_hide and i.status<>'pending' then raise invalid_parameter_value; end if;
  update public.user_invitations set status=case when status='pending' then 'cancelled' else status end,
    archived_at=case when p_hide then now() else archived_at end where id=p_id;
  insert into public.audit_log(actor_id,action_type,entity_type,entity_id,description)
  values(actor,case when p_hide then 'team_invitation_archived' else 'team_invitation_revoked' end,
    'invitation',p_id,'Оновлено стан запрошення');
end $$;
create or replace function public.stage_v1_cancel_invitation(p_id uuid) returns void
language sql security definer set search_path='' as $$
  select public.stage_v2_archive_invitation(p_id,false)
$$;

revoke execute on function stage_operations.claim_team_invitation(uuid),
  public.stage_v2_claim_invitation(uuid),public.stage_v2_password_setup_allowed(uuid),
  public.stage_v2_start_invite_delivery(uuid,uuid),public.stage_v2_finish_invite_delivery(uuid,uuid,text),
  public.stage_v2_archive_invitation(uuid,boolean),
  public.stage_v2_prepare_invitation(text,text,text,text,text[],uuid[],uuid[],boolean,boolean)
  from public,anon,authenticated;
grant execute on function public.stage_v2_claim_invitation(uuid),public.stage_v2_password_setup_allowed(uuid),
  public.stage_v2_archive_invitation(uuid,boolean),
  public.stage_v2_prepare_invitation(text,text,text,text,text[],uuid[],uuid[],boolean,boolean) to authenticated;
grant execute on function public.stage_v2_start_invite_delivery(uuid,uuid),
  public.stage_v2_finish_invite_delivery(uuid,uuid,text) to service_role;

create function stage_operations.team_employee_visible(target uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select exists(select 1 from public.profiles p join public.roles r on r.id=p.role_id
    where p.id=target and r.code='employee'
      and (stage_operations.team_lead_admin(auth.uid()) or
        (not p.is_admin
          and not exists(select 1 from public.user_show_access g where g.user_id=p.id and not public.has_show_access(g.show_id))
          and not exists(select 1 from public.user_warehouse_access g where g.user_id=p.id and not public.has_warehouse_access(g.warehouse_id)))))
$$;
revoke execute on function stage_operations.team_employee_visible(uuid) from public,anon,authenticated;

create or replace function public.stage_v1_catalog_members() returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  if not stage_operations.invitation_access(auth.uid(),'team.permissions') then raise insufficient_privilege; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('id',p.id,'name',p.full_name,'job',p.job_title,'phone',p.contact_phone,
      'active',p.is_active,'admin',p.is_admin,'email',u.email,'role',r.name,'removed',p.team_removed_at is not null,
      'editable',p.id<>auth.uid() and stage_operations.team_employee_visible(p.id),
      'actions',array(select pm.code from public.user_permissions up join public.permissions pm on pm.id=up.permission_id
        where up.user_id=p.id and up.is_allowed and stage_operations.catalog_permission_delegable(pm.code)
          and (up.expires_at is null or up.expires_at>now())),
      'shows',array(select show_id from public.user_show_access where user_id=p.id),
      'warehouses',array(select warehouse_id from public.user_warehouse_access where user_id=p.id)
    ) order by (p.id=auth.uid()) desc,p.full_name,p.id)
    from public.profiles p join public.roles r on r.id=p.role_id join auth.users u on u.id=p.id
    where p.id=auth.uid() or stage_operations.team_lead_admin(auth.uid()) or stage_operations.team_employee_visible(p.id)
  ),'[]'::jsonb);
end $$;

create function public.stage_v2_edit_person(p_member uuid,p_name text,p_phone text,p_job text) returns void
language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); before_row public.profiles%rowtype;
begin
  if actor is null or not exists(select 1 from public.profiles where id=actor and is_active)
    or (actor<>p_member and (not stage_operations.invitation_access(actor,'team.permissions')
      or not stage_operations.team_employee_visible(p_member))) then raise insufficient_privilege; end if;
  if coalesce(length(btrim(p_name)),0) not between 1 and 120 or length(coalesce(p_job,''))>120
    or (nullif(btrim(p_phone),'') is not null and
      (length(p_phone)>40 or p_phone !~ '^[+0-9][0-9 ().-]*$' or length(regexp_replace(p_phone,'[^0-9]','','g')) not between 7 and 15))
    then raise invalid_parameter_value; end if;
  perform pg_advisory_xact_lock(25110281);
  select * into before_row from public.profiles where id=p_member for update;
  if not found or before_row.team_removed_at is not null then raise insufficient_privilege; end if;
  update public.profiles set full_name=btrim(p_name),contact_phone=nullif(btrim(p_phone),''),
    job_title=case when actor<>p_member then nullif(btrim(p_job),'') else job_title end where id=p_member;
  insert into public.audit_log(actor_id,action_type,entity_type,entity_id,description)
  values(actor,'team_personal_data_changed','profile',p_member,'Змінено контактні дані профілю');
end $$;

create function public.stage_v2_member_state(p_member uuid,p_state text) returns void
language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); member public.profiles%rowtype;
begin
  if p_member=actor or not stage_operations.invitation_access(actor,'team.permissions')
    or p_state is null or p_state not in ('active','inactive','removed') then raise insufficient_privilege; end if;
  perform pg_advisory_xact_lock(25110281);
  select * into member from public.profiles where id=p_member for update;
  if not found or not stage_operations.team_employee_visible(p_member) then raise insufficient_privilege; end if;
  if p_state='inactive' and member.team_removed_at is not null then raise invalid_parameter_value; end if;
  update public.profiles set is_active=(p_state='active'),
    team_removed_at=case when p_state='removed' then coalesce(team_removed_at,now()) else null end
  where id=p_member;
  if member.is_admin and not exists(select 1 from public.profiles p where p.is_active and p.is_admin
    and stage_operations.invitation_access(p.id,'team.invite') and stage_operations.invitation_access(p.id,'team.permissions'))
    then raise insufficient_privilege; end if;
  insert into public.audit_log(actor_id,action_type,entity_type,entity_id,description,new_values)
  values(actor,'team_member_state_changed','profile',p_member,'Оновлено стан працівника',jsonb_build_object('state',p_state));
end $$;

create function public.stage_v2_transfer_tasks(p_member uuid,p_recipient uuid) returns integer
language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); moved integer;
begin
  if p_member=p_recipient or not stage_operations.invitation_access(actor,'team.permissions')
    or not public.has_permission('team.manage') or not stage_operations.team_employee_visible(p_member)
    or not stage_operations.team_employee_visible(p_recipient) then raise insufficient_privilege; end if;
  perform pg_advisory_xact_lock(25110281);
  if not exists(select 1 from public.profiles where id=p_recipient and is_active and team_removed_at is null)
    then raise insufficient_privilege; end if;
  -- Warehouse inspection ownership follows the separate warehouse procedure.
  update public.stage_tasks t set owner_id=p_recipient
  where t.owner_id=p_member and t.status<>'done' and t.inspection_id is null
    and t.assigned_by is distinct from p_recipient
    and (t.show_id is null or (public.has_show_access(t.show_id) and exists(
      select 1 from public.user_show_access s where s.user_id=p_recipient and s.show_id=t.show_id)));
  get diagnostics moved = row_count;
  insert into public.audit_log(actor_id,action_type,entity_type,entity_id,description,new_values)
  values(actor,'team_tasks_transferred','profile',p_member,'Передано активні завдання',
    jsonb_build_object('recipient',p_recipient,'count',moved));
  return moved;
end $$;

revoke execute on function public.stage_v2_edit_person(uuid,text,text,text),public.stage_v2_member_state(uuid,text),
  public.stage_v2_transfer_tasks(uuid,uuid) from public,anon,authenticated;
grant execute on function public.stage_v2_edit_person(uuid,text,text,text),public.stage_v2_member_state(uuid,text),
  public.stage_v2_transfer_tasks(uuid,uuid) to authenticated;

create or replace function public.stage_v1_prepare_invitation(
  p_email text,p_name text,p_phone text,p_job text,p_actions text[],p_shows uuid[],p_warehouses uuid[]
) returns uuid language plpgsql security definer set search_path=''
as $$
declare
  actor uuid:=auth.uid();
  invitation uuid;
  normalized_email text:=lower(btrim(p_email));
  selected_role uuid;
  permissions text[]:=coalesce(p_actions,'{}');
begin
  if not stage_operations.invitation_access(actor,'team.invite')
    or not stage_operations.invitation_access(actor,'team.permissions') then raise insufficient_privilege; end if;
  if coalesce(length(normalized_email),0) not between 3 and 254
    or normalized_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'
    or coalesce(length(btrim(p_name)),0) not between 1 and 120
    or length(coalesce(p_job,''))>120
    or (nullif(btrim(p_phone),'') is not null and
      (length(p_phone)>40 or p_phone !~ '^[+0-9][0-9 ().-]*$' or length(regexp_replace(p_phone,'[^0-9]','','g')) not between 7 and 15))
    or cardinality(permissions)>16 then raise invalid_parameter_value; end if;
  if exists(select 1 from unnest(permissions) code where code is null or
    not stage_operations.catalog_permission_delegable(code)
    or not stage_operations.invitation_access(actor,code)) then raise insufficient_privilege; end if;
  if exists(select 1 from unnest(p_shows) id where id is null or not exists(select 1 from public.shows s where s.id=id) or not public.has_show_access(id))
    or exists(select 1 from unnest(p_warehouses) id where id is null or not exists(select 1 from public.warehouses w where w.id=id) or not public.has_warehouse_access(id)) then raise insufficient_privilege; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(normalized_email,90210));
  if exists(select 1 from auth.users u join public.profiles p on p.id=u.id where lower(u.email)=normalized_email)
    or exists(select 1 from public.user_invitations i where lower(i.email)=normalized_email and status='pending' and expires_at>now()) then
    raise exception 'Для цієї адреси вже є профіль або активне запрошення' using errcode='23505';
  end if;
  select id into strict selected_role from public.roles where code='employee';
  insert into public.user_invitations(email,role_id,invited_by,status,expires_at,delivery_state,onboarding)
    values(normalized_email,selected_role,actor,'pending',now()+interval '7 days',null,
      jsonb_build_object('name',btrim(p_name),'job',nullif(btrim(p_job),''),'phone',nullif(btrim(p_phone),''),
        'actions',permissions,
        'shows',coalesce(p_shows,array(select id from public.shows where public.has_show_access(id))),
        'warehouses',coalesce(p_warehouses,array(select id from public.warehouses where public.has_warehouse_access(id)))))
    returning id into invitation;
  return invitation;
end;
$$;

create or replace function public.stage_v1_save_catalog_member(p_member uuid,p_job text,p_active boolean,
    p_actions text[],p_shows uuid[],p_warehouses uuid[])
returns void language plpgsql security definer set search_path='' as $$
declare member public.profiles%rowtype; actor uuid:=auth.uid();
begin
  if not stage_operations.invitation_access(actor,'team.permissions') or p_member=actor
    or p_active is null or length(coalesce(p_job,''))>120
    or p_shows is null or p_warehouses is null or p_actions is null then raise insufficient_privilege; end if;
  perform pg_catalog.pg_advisory_xact_lock(25110281);
  select * into member from public.profiles where id=p_member for update;
  if not found or member.team_removed_at is not null or (member.is_admin and not stage_operations.team_lead_admin(actor)) or not exists(select 1 from public.roles where id=member.role_id and code='employee')
    or exists(select from public.user_show_access g where g.user_id=p_member and not public.has_show_access(g.show_id))
    or exists(select from public.user_warehouse_access g where g.user_id=p_member and not public.has_warehouse_access(g.warehouse_id))
    or exists(select 1 from unnest(p_actions) code where code is null
      or not stage_operations.catalog_permission_delegable(code)
      or not stage_operations.invitation_access(actor,code))
    or exists(select 1 from unnest(p_shows) x where not public.has_show_access(x) or not exists(select 1 from public.shows s where s.id=x))
    or exists(select 1 from unnest(p_warehouses) x where not public.has_warehouse_access(x) or not exists(select 1 from public.warehouses w where w.id=x))
    then raise insufficient_privilege; end if;
  update public.profiles set job_title=nullif(btrim(p_job),''),is_active=p_active where id=p_member;
  insert into public.user_permissions(user_id,permission_id,is_allowed,granted_by)
  select p_member,id,code=any(p_actions),actor from public.permissions
  where stage_operations.catalog_permission_delegable(code)
    and stage_operations.invitation_access(actor,code)
  on conflict(user_id,permission_id) do update set is_allowed=excluded.is_allowed,granted_by=actor,expires_at=null;
  delete from public.user_show_access where user_id=p_member and not(show_id=any(p_shows));
  insert into public.user_show_access(user_id,show_id,granted_by)
  select p_member,x,actor from unnest(p_shows) x on conflict do nothing;
  delete from public.user_warehouse_access where user_id=p_member and not(warehouse_id=any(p_warehouses));
  insert into public.user_warehouse_access(user_id,warehouse_id,granted_by)
  select p_member,x,actor from unnest(p_warehouses) x on conflict do nothing;
  insert into public.audit_log(actor_id,action_type,entity_type,entity_id,description,new_values)
  values(actor,'team_access_changed','profile',p_member,'Змінено доступ працівника',
    jsonb_build_object('active',p_active,'permissions',p_actions,'shows',p_shows,'warehouses',p_warehouses));
end;
$$;

create or replace function public.stage_v1_retry_invitation(p_id uuid)
returns jsonb
language plpgsql security definer set search_path=''
as $$
declare
  actor uuid := auth.uid();
  email_address text;
  invite public.user_invitations%rowtype;
begin
  if not stage_operations.invitation_access(actor,'team.invite')
    or not stage_operations.invitation_access(actor,'team.permissions') then raise insufficient_privilege; end if;

  select lower(i.email) into email_address from public.user_invitations i
    where i.id=p_id and i.invited_by=actor and i.onboarding is not null and i.delivery_state is null;
  if not found then raise insufficient_privilege; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(email_address,90210));

  select * into invite from public.user_invitations i
    where i.id=p_id and i.invited_by=actor and i.status='pending' and i.onboarding is not null and i.delivery_state is null
    for update;
  if not found then raise insufficient_privilege; end if;
  if exists(select 1 from auth.users u join public.profiles p on p.id=u.id where lower(u.email)=email_address)
    or exists(select 1 from public.user_invitations i where lower(i.email)=email_address and i.id<>p_id
      and i.status='pending' and i.expires_at>now()) then
    raise unique_violation;
  end if;

  update public.user_invitations set expires_at=now()+interval '7 days' where id=invite.id;
  return jsonb_build_object('email',email_address,'name',invite.onboarding->>'name',
    'confirmed',exists(select 1 from auth.users u where lower(u.email)=email_address and u.email_confirmed_at is not null));
end;
$$;

commit;
