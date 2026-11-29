begin;

create function public.stage_v3_save_member_access(
  p_member uuid, p_actions text[], p_shows uuid[], p_warehouses uuid[]
) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  actor uuid:=auth.uid();
  saved jsonb;
begin
  perform pg_catalog.pg_advisory_xact_lock(25110281);
  if not stage_operations.invitation_access(actor,'team.permissions')
    or p_member is null or p_member=actor or not stage_operations.team_employee_visible(p_member)
    or p_actions is null or p_shows is null or p_warehouses is null
    then raise insufficient_privilege; end if;

  perform 1 from public.profiles where id=p_member and team_removed_at is null for update;
  if not found
    or exists(select 1 from public.user_show_access g where g.user_id=p_member and not public.has_show_access(g.show_id))
    or exists(select 1 from public.user_warehouse_access g where g.user_id=p_member and not public.has_warehouse_access(g.warehouse_id))
    or exists(select 1 from unnest(p_actions) code where code is null
      or not stage_operations.catalog_permission_delegable(code)
      or not stage_operations.invitation_access(actor,code))
    or exists(select 1 from unnest(p_shows) as scope(show_id) where scope.show_id is null
      or not public.has_show_access(scope.show_id) or not exists(select 1 from public.shows s where s.id=scope.show_id))
    or exists(select 1 from unnest(p_warehouses) as scope(warehouse_id) where scope.warehouse_id is null
      or not public.has_warehouse_access(scope.warehouse_id) or not exists(select 1 from public.warehouses w where w.id=scope.warehouse_id))
    then raise insufficient_privilege; end if;

  -- Only modify individual grants this actor can delegate. Re-saving an existing
  -- allow must not silently extend its expiry, or overwrite unrelated grants.
  insert into public.user_permissions as current_grant(user_id,permission_id,is_allowed,granted_by)
  select p_member,id,code=any(p_actions),actor from public.permissions
  where stage_operations.catalog_permission_delegable(code)
    and stage_operations.invitation_access(actor,code)
  on conflict(user_id,permission_id) do update
    set is_allowed=excluded.is_allowed,granted_by=actor,expires_at=null
    where current_grant.is_allowed is distinct from excluded.is_allowed
      or current_grant.expires_at<=now();

  delete from public.user_show_access where user_id=p_member and not(show_id=any(p_shows));
  insert into public.user_show_access(user_id,show_id,granted_by)
  select p_member,id,actor from unnest(p_shows) id on conflict do nothing;
  delete from public.user_warehouse_access where user_id=p_member and not(warehouse_id=any(p_warehouses));
  insert into public.user_warehouse_access(user_id,warehouse_id,granted_by)
  select p_member,id,actor from unnest(p_warehouses) id on conflict do nothing;

  select jsonb_build_object(
    'actions',array(select pm.code from public.user_permissions u join public.permissions pm on pm.id=u.permission_id
      where u.user_id=p_member and u.is_allowed and stage_operations.catalog_permission_delegable(pm.code)
        and (u.expires_at is null or u.expires_at>now()) order by pm.code),
    'shows',array(select show_id from public.user_show_access where user_id=p_member order by show_id),
    'warehouses',array(select warehouse_id from public.user_warehouse_access where user_id=p_member order by warehouse_id)
  ) into saved;
  insert into public.audit_log(actor_id,action_type,entity_type,entity_id,description,new_values)
  values(actor,'team_access_changed','profile',p_member,'Змінено доступ працівника',saved);
  return saved;
end;
$$;

create function public.stage_v3_profile_access_stamp() returns jsonb
language sql stable security definer set search_path='' as $$
  select coalesce((
    select jsonb_build_object('active',p.is_active and p.team_removed_at is null,
      'revision',md5(jsonb_build_array(p.is_admin,p.role_id,p.full_name,p.job_title,p.contact_phone,u.email,
        array(select permission_id from public.role_permissions where role_id=p.role_id order by permission_id),
        array(select jsonb_build_array(permission_id,is_allowed,expires_at)
          from public.user_permissions where user_id=p.id and (expires_at is null or expires_at>now()) order by permission_id),
        array(select show_id from public.user_show_access where user_id=p.id order by show_id),
        array(select warehouse_id from public.user_warehouse_access where user_id=p.id order by warehouse_id)
      )::text))
    from public.profiles p join auth.users u on u.id=p.id where p.id=auth.uid()
  ),'{"active":false}'::jsonb)
$$;

revoke execute on function public.stage_v3_save_member_access(uuid,text[],uuid[],uuid[]),
  public.stage_v3_profile_access_stamp() from public,anon,authenticated;
grant execute on function public.stage_v3_save_member_access(uuid,text[],uuid[],uuid[]),
  public.stage_v3_profile_access_stamp() to authenticated;

commit;
