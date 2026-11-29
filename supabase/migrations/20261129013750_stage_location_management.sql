begin;

alter table public.shows
  add column venue text,
  add column starts_on date,
  add column ends_on date,
  add column revision integer not null default 0,
  add column is_planned boolean not null default false,
  add constraint stage_show_planning_state check (not is_planned or status='paused'),
  add constraint stage_show_period_check check (
    (starts_on is null or isfinite(starts_on))
    and (ends_on is null or isfinite(ends_on))
    and (starts_on is null or ends_on is null or starts_on <= ends_on)
  );

alter table public.warehouses
  add column kind text check (kind in ('main','mobile','archive')),
  add column cover_url text,
  add column revision integer not null default 0;

grant select (venue, starts_on, ends_on, revision, is_planned) on public.shows to authenticated;
grant select (kind, cover_url, revision) on public.warehouses to authenticated;

insert into public.permissions(code,name,module) values
  ('shows.create','Створення шоу','shows'), ('shows.edit','Редагування шоу','shows'),
  ('warehouses.create','Створення складів','warehouses'), ('warehouses.edit','Редагування складів','warehouses')
on conflict(code) do nothing;

insert into public.role_permissions(role_id,permission_id)
select r.id,p.id from public.roles r cross join public.permissions p
where r.code in ('executive_producer','creative_producer')
  and p.code in ('shows.create','shows.edit','warehouses.create','warehouses.edit')
on conflict do nothing;

create function stage_operations.catalog_permission_delegable(p_code text)
returns boolean language sql immutable security invoker set search_path = ''
as $$
  select p_code in ('assets.view','assets.create','assets.edit','assets.photos','assets.documents','assets.qr_print',
    'reservations.create','reservations.view','shows.view','warehouses.view',
    'shows.create','shows.edit','warehouses.create','warehouses.edit')
$$;
revoke execute on function stage_operations.catalog_permission_delegable(text) from public, anon, authenticated;

-- The existing invitation, acceptance and access editor all use the same allowlist.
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
  insert into public.user_invitations(email,role_id,invited_by,status,expires_at,onboarding)
    values(normalized_email,selected_role,actor,'pending',now()+interval '7 days',
      jsonb_build_object('name',btrim(p_name),'job',nullif(btrim(p_job),''),'phone',nullif(btrim(p_phone),''),
        'actions',permissions,
        'shows',coalesce(p_shows,array(select id from public.shows where public.has_show_access(id))),
        'warehouses',coalesce(p_warehouses,array(select id from public.warehouses where public.has_warehouse_access(id)))))
    returning id into invitation;
  return invitation;
end;
$$;

create or replace function public.stage_v1_claim_invitation()
returns boolean language plpgsql security definer set search_path=''
as $$
declare
  actor uuid:=auth.uid();
  email_address text;
  invite public.user_invitations%rowtype;
begin
  select lower(email) into email_address from auth.users where id=actor and email_confirmed_at is not null;
  if email_address is null or exists(select 1 from public.profiles where id=actor) then return false; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(email_address,90210));
  select * into invite from public.user_invitations where lower(email)=email_address
    and status='pending' and expires_at>now() and onboarding is not null order by created_at desc limit 1 for update;
  if not found or not stage_operations.invitation_access(invite.invited_by,'team.invite')
    or not stage_operations.invitation_access(invite.invited_by,'team.permissions')
    or not exists(select 1 from public.roles where id=invite.role_id and code='employee') then return false; end if;
  insert into public.profiles(id,full_name,role_id,is_admin,is_active,job_title,contact_phone)
    values(actor,invite.onboarding->>'name',invite.role_id,false,true,invite.onboarding->>'job',invite.onboarding->>'phone')
    on conflict(id) do nothing;
  if not found then return false; end if;
  insert into public.user_permissions(user_id,permission_id,is_allowed,granted_by)
    select actor,p.id,(invite.onboarding->'actions') ? p.code
      and stage_operations.catalog_permission_delegable(p.code)
      and stage_operations.invitation_access(invite.invited_by,p.code),invite.invited_by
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
    'permissions', (select coalesce(jsonb_agg(jsonb_build_object('code',code,'name',name) order by name),'[]')
      from public.permissions where stage_operations.catalog_permission_delegable(code)
        and stage_operations.invitation_access(auth.uid(),code)),
    'shows',(select coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name) order by name),'[]')
      from public.shows where public.has_show_access(id)),
    'warehouses',(select coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name) order by name),'[]')
      from public.warehouses where public.has_warehouse_access(id)),
    'invitations',(select coalesce(jsonb_agg(to_jsonb(i) order by i.expires_at desc),'[]')
      from (select id,email,status,expires_at from public.user_invitations where invited_by=auth.uid() and onboarding is not null order by created_at desc limit 50) i)
  );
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
  if not found or member.is_admin or not exists(select 1 from public.roles where id=member.role_id and code='employee')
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

create function stage_operations.save_show(p_id uuid, p_revision integer, p_name text, p_description text,
  p_status text, p_venue text, p_starts date, p_ends date, p_cover_url text)
returns uuid language plpgsql security definer set search_path=''
as $$
declare
  actor uuid:=auth.uid();
  previous public.shows%rowtype;
  saved public.shows%rowtype;
begin
  if actor is null or not public.has_permission('shows.view')
    or not public.has_permission(case when p_id is null then 'shows.create' else 'shows.edit' end)
    or (p_id is not null and not public.has_show_access(p_id)) then
    raise insufficient_privilege using message='Недостатньо прав для збереження шоу';
  end if;
  p_name:=btrim(p_name);
  p_cover_url:=nullif(btrim(p_cover_url),'');
  if coalesce(length(p_name),0) not between 1 and 160 or p_status is null
    or p_status not in ('planned','active','paused','archived')
    or length(coalesce(p_venue,''))>240 or length(coalesce(p_description,''))>5000
    or (p_cover_url is not null and (length(p_cover_url)>2048 or p_cover_url !~ '^https://[^[:space:]/@?#]+(/[^[:space:]]*)?$'))
    or (p_starts is not null and not isfinite(p_starts)) or (p_ends is not null and not isfinite(p_ends))
    or (p_starts is not null and p_ends is not null and p_ends<p_starts) then
    raise invalid_parameter_value using message='Перевірте назву, дати, стан і HTTPS-посилання на обкладинку';
  end if;

  if p_id is null then
    insert into public.shows(name,description,status,is_planned,venue,starts_on,ends_on,cover_url)
    values(p_name,nullif(btrim(p_description),''),case when p_status='planned' then 'paused' else p_status end,
      p_status='planned',nullif(btrim(p_venue),''),p_starts,p_ends,p_cover_url)
    returning * into saved;
    if not public.has_show_access(saved.id) then
      insert into public.user_show_access(user_id,show_id,granted_by) values(actor,saved.id,actor);
    end if;
  else
    select * into previous from public.shows where id=p_id for update;
    if not found or not public.has_show_access(p_id) then raise insufficient_privilege; end if;
    if p_revision is distinct from previous.revision then
      raise exception 'Шоу вже оновлено. Відкрийте останню версію картки.' using errcode='40001';
    end if;
    if p_status is distinct from previous.status and p_status='archived' and exists(
      select 1 from public.reservations where show_id=p_id and status in ('pending','approved','issued')
    ) then
      raise exception 'Спочатку завершіть активні бронювання шоу.' using errcode='23514';
    end if;
    update public.shows set name=p_name, description=nullif(btrim(p_description),''),status=case when p_status='planned' then 'paused' else p_status end,
      is_planned=(p_status='planned'),venue=nullif(btrim(p_venue),''),starts_on=p_starts,ends_on=p_ends,cover_url=p_cover_url,revision=revision+1
    where id=p_id returning * into saved;
  end if;
  insert into public.audit_log(actor_id,action_type,entity_type,entity_id,show_id,description,old_values,new_values)
  values(actor,case when p_id is null then 'show_created' else 'show_updated' end,'show',saved.id,saved.id,
    case when p_id is null then 'Створено шоу' else 'Оновлено шоу' end,to_jsonb(previous),to_jsonb(saved));
  return saved.id;
end;
$$;

create function stage_operations.save_warehouse(p_id uuid, p_revision integer, p_name text, p_description text,
  p_kind text, p_address text, p_cover_url text)
returns uuid language plpgsql security definer set search_path=''
as $$
declare
  actor uuid:=auth.uid();
  previous public.warehouses%rowtype;
  saved public.warehouses%rowtype;
begin
  if actor is null or not public.has_permission('warehouses.view')
    or not public.has_permission(case when p_id is null then 'warehouses.create' else 'warehouses.edit' end)
    or (p_id is not null and not public.has_warehouse_access(p_id)) then
    raise insufficient_privilege using message='Недостатньо прав для збереження складу';
  end if;
  p_name:=btrim(p_name);
  p_cover_url:=nullif(btrim(p_cover_url),'');
  if coalesce(length(p_name),0) not between 1 and 160 or (p_kind is not null and p_kind not in ('main','mobile','archive'))
    or length(coalesce(p_address,''))>300 or length(coalesce(p_description,''))>5000
    or (p_cover_url is not null and (length(p_cover_url)>2048 or p_cover_url !~ '^https://[^[:space:]/@?#]+(/[^[:space:]]*)?$')) then
    raise invalid_parameter_value using message='Перевірте назву, тип, адресу й HTTPS-посилання на обкладинку';
  end if;

  if p_id is null then
    insert into public.warehouses(name,description,kind,address,cover_url)
    values(p_name,nullif(btrim(p_description),''),p_kind,nullif(btrim(p_address),''),p_cover_url)
    returning * into saved;
    if not public.has_warehouse_access(saved.id) then
      insert into public.user_warehouse_access(user_id,warehouse_id,granted_by) values(actor,saved.id,actor);
    end if;
  else
    select * into previous from public.warehouses where id=p_id for update;
    if not found or not public.has_warehouse_access(p_id) then raise insufficient_privilege; end if;
    if p_revision is distinct from previous.revision then
      raise exception 'Склад уже оновлено. Відкрийте останню версію картки.' using errcode='40001';
    end if;
    update public.warehouses set name=p_name,description=nullif(btrim(p_description),''),kind=p_kind,
      address=nullif(btrim(p_address),''),cover_url=p_cover_url,revision=revision+1
    where id=p_id returning * into saved;
  end if;
  insert into public.audit_log(actor_id,action_type,entity_type,entity_id,warehouse_id,description,old_values,new_values)
  values(actor,case when p_id is null then 'warehouse_created' else 'warehouse_updated' end,'warehouse',saved.id,saved.id,
    case when p_id is null then 'Створено склад' else 'Оновлено склад' end,to_jsonb(previous),to_jsonb(saved));
  return saved.id;
end;
$$;

create function public.stage_save_show(p_id uuid, p_revision integer, p_name text, p_description text,
  p_status text, p_venue text, p_starts date, p_ends date, p_cover_url text)
returns uuid language sql security invoker set search_path=''
as $$ select stage_operations.save_show(p_id,p_revision,p_name,p_description,p_status,p_venue,p_starts,p_ends,p_cover_url) $$;

create function public.stage_save_warehouse(p_id uuid, p_revision integer, p_name text, p_description text,
  p_kind text, p_address text, p_cover_url text)
returns uuid language sql security invoker set search_path=''
as $$ select stage_operations.save_warehouse(p_id,p_revision,p_name,p_description,p_kind,p_address,p_cover_url) $$;

revoke execute on function stage_operations.save_show(uuid,integer,text,text,text,text,date,date,text),
  stage_operations.save_warehouse(uuid,integer,text,text,text,text,text),
  public.stage_save_show(uuid,integer,text,text,text,text,date,date,text),
  public.stage_save_warehouse(uuid,integer,text,text,text,text,text) from public,anon,authenticated;
grant execute on function stage_operations.save_show(uuid,integer,text,text,text,text,date,date,text),
  stage_operations.save_warehouse(uuid,integer,text,text,text,text,text),
  public.stage_save_show(uuid,integer,text,text,text,text,date,date,text),
  public.stage_save_warehouse(uuid,integer,text,text,text,text,text) to authenticated;

-- The inbox uses its existing recipient-only RLS for these classifications.
grant select (notification_type, entity_type) on public.notifications to authenticated;

create or replace function stage_operations.list_reservations()
returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'can_create', auth.uid() is not null and public.has_permission('reservations.create'),
    'reservations', coalesce((
      select jsonb_agg(to_jsonb(request) order by request.start_date, request.id)
      from (
        select r.id, r.show_id, s.name as show_name, r.status, r.start_date, r.end_date, r.purpose, r.rejection_reason,
          p.full_name as responsible_name,
          r.status = 'pending' and stage_operations.reservation_decision_allowed(r.id, 'reservations.approve') as can_approve,
          r.status = 'pending' and stage_operations.reservation_decision_allowed(r.id, 'reservations.reject') as can_reject,
          coalesce((
            select jsonb_agg(jsonb_build_object(
              'name', a.name, 'number', a.inventory_number, 'quantity', i.quantity, 'unit', a.unit
            ) order by a.name)
            from public.reservation_items i join public.assets a on a.id = i.asset_id
            where i.reservation_id = r.id and (
              stage_operations.reservation_decision_allowed(r.id, 'reservations.approve')
              or stage_operations.reservation_decision_allowed(r.id, 'reservations.reject')
              or stage_operations.reservation_asset_visible(a.show_id, a.warehouse_id, a.is_marketing_asset)
            )
          ), '[]'::jsonb) as items
        from public.reservations r
        join public.shows s on s.id = r.show_id
        join public.profiles p on p.id = r.responsible_id
        where auth.uid() is not null and (
          (public.has_permission('reservations.view') and public.has_show_access(r.show_id))
          or (r.requested_by = auth.uid() and public.has_permission('reservations.create'))
          or stage_operations.reservation_decision_allowed(r.id, 'reservations.approve')
          or stage_operations.reservation_decision_allowed(r.id, 'reservations.reject')
        )
        order by (r.end_date <= now()), r.start_date, r.id
        limit 100
      ) request
    ), '[]'::jsonb)
  );
$$;

commit;
