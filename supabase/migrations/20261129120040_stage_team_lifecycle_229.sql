begin;

create function stage_operations.team_employee_dependencies(member uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare fk record; matches bigint; dependencies jsonb:='{}';
begin
  if exists(select 1 from pg_catalog.pg_constraint c where c.contype='f'
    and c.confrelid='public.profiles'::regclass and cardinality(c.conkey)<>1) then
    raise exception 'Нові зв’язки профілю потребують окремої перевірки перед видаленням.' using errcode='23503';
  end if;
  for fk in
    select n.nspname as schema_name,t.relname as table_name,a.attname as column_name
    from pg_catalog.pg_constraint c
    join pg_catalog.pg_class t on t.oid=c.conrelid
    join pg_catalog.pg_namespace n on n.oid=t.relnamespace
    join pg_catalog.pg_attribute a on a.attrelid=t.oid and a.attnum=c.conkey[1]
    where c.contype='f' and c.confrelid='public.profiles'::regclass and cardinality(c.conkey)=1
      and not (n.nspname='public' and a.attname='user_id'
        and t.relname in ('user_permissions','user_show_access','user_warehouse_access'))
      and not (n.nspname='stage_operations' and t.relname='catalog_favorites' and a.attname='profile_id')
  loop
    execute format('select count(*) from %I.%I where %I=$1',fk.schema_name,fk.table_name,fk.column_name) into matches using member;
    if matches>0 then
      dependencies:=dependencies||jsonb_build_object(fk.table_name||'.'||fk.column_name,matches);
    end if;
  end loop;
  return dependencies;
end $$;
revoke execute on function stage_operations.team_employee_dependencies(uuid) from public,anon,authenticated;

create function public.stage_v3_member_dependencies(p_member uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  if p_member is null or p_member=auth.uid() or not stage_operations.team_lead_admin(auth.uid())
    or not stage_operations.team_employee_visible(p_member) then raise insufficient_privilege; end if;
  return stage_operations.team_employee_dependencies(p_member);
end $$;

create function public.stage_v3_delete_member(p_member uuid) returns void
language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); member public.profiles%rowtype;
begin
  if p_member is null or p_member=actor or not stage_operations.team_lead_admin(actor) then raise insufficient_privilege; end if;
  perform pg_advisory_xact_lock(25110281);
  perform 1 from auth.users where id=p_member for update;
  select * into member from public.profiles where id=p_member for update;
  if not found or not stage_operations.team_employee_visible(p_member) or not stage_operations.team_lead_admin(actor)
    then raise insufficient_privilege; end if;
  if member.is_admin and not exists(select 1 from public.profiles where id<>p_member and is_active and is_admin
    and stage_operations.invitation_access(id,'team.permissions') and stage_operations.invitation_access(id,'team.invite'))
    then raise insufficient_privilege; end if;
  if stage_operations.team_employee_dependencies(p_member)<>'{}'::jsonb then
    raise exception 'Збережіть робочі зв’язки працівника перед остаточним видаленням.' using errcode='23503';
  end if;
  if exists(select 1 from pg_catalog.pg_constraint c
    join pg_catalog.pg_class t on t.oid=c.conrelid
    join pg_catalog.pg_namespace n on n.oid=t.relnamespace
    where c.contype='f' and c.confrelid='auth.users'::regclass and n.nspname<>'auth'
      and c.conrelid<>'public.profiles'::regclass) then
    raise exception 'Є зовнішні зв’язки облікових записів Auth, що потребують перевірки.' using errcode='23503';
  end if;
  delete from stage_operations.catalog_favorites where profile_id=p_member;
  delete from public.user_permissions where user_id=p_member;
  delete from public.user_show_access where user_id=p_member;
  delete from public.user_warehouse_access where user_id=p_member;
  delete from public.profiles where id=p_member;
  delete from auth.users where id=p_member;
  insert into public.audit_log(actor_id,action_type,entity_type,entity_id,description)
  values(actor,'team_member_deleted','profile',p_member,'Остаточно видалено обліковий запис працівника');
end $$;

create function public.stage_v3_delete_invitation(p_invitation uuid) returns void
language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); email_key text; previous_status text;
begin
  if not stage_operations.invitation_access(actor,'team.invite')
    or not stage_operations.invitation_access(actor,'team.permissions') then raise insufficient_privilege; end if;
  select lower(email) into email_key from public.user_invitations where id=p_invitation
    and onboarding is not null and (invited_by=actor or stage_operations.team_lead_admin(actor));
  if not found then raise insufficient_privilege; end if;
  perform pg_advisory_xact_lock(pg_catalog.hashtextextended(email_key,90210));
  delete from public.user_invitations where id=p_invitation and onboarding is not null
    and (invited_by=actor or stage_operations.team_lead_admin(actor)) returning status into previous_status;
  if not found then raise insufficient_privilege; end if;
  insert into public.audit_log(actor_id,action_type,entity_type,entity_id,description,old_values)
  values(actor,'team_invitation_deleted','invitation',p_invitation,'Остаточно видалено запрошення',
    jsonb_build_object('status',previous_status));
end $$;

revoke execute on function public.stage_v3_member_dependencies(uuid),public.stage_v3_delete_member(uuid),
  public.stage_v3_delete_invitation(uuid) from public,anon,authenticated;
grant execute on function public.stage_v3_member_dependencies(uuid),public.stage_v3_delete_member(uuid),
  public.stage_v3_delete_invitation(uuid) to authenticated;

create or replace function public.stage_v1_invitation_options()
returns jsonb language plpgsql stable security definer set search_path=''
as $$
begin
  if not stage_operations.invitation_access(auth.uid(),'team.invite')
    or not stage_operations.invitation_access(auth.uid(),'team.permissions') then raise insufficient_privilege; end if;
  return jsonb_build_object(
    'permanent_deletion',stage_operations.team_lead_admin(auth.uid()),
    'can_delegate_admin',stage_operations.team_lead_admin(auth.uid()),
    'permissions', (select coalesce(jsonb_agg(jsonb_build_object('code',code,'name',name) order by name),'[]')
      from public.permissions where stage_operations.catalog_permission_delegable(code)
        and stage_operations.invitation_access(auth.uid(),code)),
    'shows',(select coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name) order by name),'[]')
      from public.shows where public.has_show_access(id)),
    'warehouses',(select coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name) order by name),'[]')
      from public.warehouses where public.has_warehouse_access(id)),
    'invitations',(select coalesce(jsonb_agg(to_jsonb(i) order by i.expires_at desc),'[]')
      from (select id,email,status,created_at,expires_at,delivery_state,delivery_error,archived_at, onboarding->>'name' as name, onboarding->>'job' as job from public.user_invitations where (invited_by=auth.uid() or stage_operations.team_lead_admin(auth.uid())) and onboarding is not null order by created_at desc limit 50) i)
  );
end;
$$;

commit;
