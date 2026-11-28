begin;
-- Existing privileged staff are excluded from this scoped employee editor.
create function public.stage_v1_catalog_members()
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  if not stage_operations.invitation_access(auth.uid(),'team.permissions') then raise insufficient_privilege; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('id',p.id,'name',p.full_name,'job',p.job_title,
      'active',p.is_active,'admin',p.is_admin,'email',u.email,
      'actions',array(select pm.code from public.user_permissions up join public.permissions pm on pm.id=up.permission_id
        where up.user_id=p.id and up.is_allowed and (up.expires_at is null or up.expires_at>now())),
      'shows',array(select show_id from public.user_show_access where user_id=p.id),
      'warehouses',array(select warehouse_id from public.user_warehouse_access where user_id=p.id)
    ) order by p.full_name,p.id)
    from public.profiles p join public.roles r on r.id=p.role_id join auth.users u on u.id=p.id
    where r.code='employee' and p.id<>auth.uid()
      and not exists(select from public.user_show_access g where g.user_id=p.id and not public.has_show_access(g.show_id))
      and not exists(select from public.user_warehouse_access g where g.user_id=p.id and not public.has_warehouse_access(g.warehouse_id))
  ),'[]'::jsonb);
end;
$$;

create function public.stage_v1_save_catalog_member(p_member uuid,p_job text,p_active boolean,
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
      or code not in ('assets.view','assets.create','assets.edit','assets.photos','assets.documents','assets.qr_print','reservations.create','reservations.view','shows.view','warehouses.view')
      or not stage_operations.invitation_access(actor,code))
    or exists(select 1 from unnest(p_shows) x where not public.has_show_access(x) or not exists(select 1 from public.shows s where s.id=x))
    or exists(select 1 from unnest(p_warehouses) x where not public.has_warehouse_access(x) or not exists(select 1 from public.warehouses w where w.id=x))
    then raise insufficient_privilege; end if;
  update public.profiles set job_title=nullif(btrim(p_job),''),is_active=p_active where id=p_member;
  insert into public.user_permissions(user_id,permission_id,is_allowed,granted_by)
  select p_member,id,code=any(p_actions),actor from public.permissions
  where code in ('assets.view','assets.create','assets.edit','assets.photos','assets.documents','assets.qr_print','reservations.create','reservations.view','shows.view','warehouses.view')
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
revoke execute on function public.stage_v1_catalog_members(),public.stage_v1_save_catalog_member(uuid,text,boolean,text[],uuid[],uuid[]) from public,anon,authenticated;
grant execute on function public.stage_v1_catalog_members(),public.stage_v1_save_catalog_member(uuid,text,boolean,text[],uuid[],uuid[]) to authenticated;
create function public.stage_v1_set_catalog_admin(p_member uuid,p_admin boolean)
returns void language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid();
begin
  if p_member=actor or p_admin is null
    or not stage_operations.invitation_access(actor,'team.permissions')
    or not stage_operations.invitation_access(actor,'team.invite')
    or stage_operations.import_role() not in ('executive_producer','creative_producer') then
    raise insufficient_privilege;
  end if;
  perform pg_catalog.pg_advisory_xact_lock(25110281);
  update public.profiles p set is_admin=p_admin where p.id=p_member and p.is_active
    and exists(select 1 from public.roles where id=p.role_id and code='employee')
    and p.is_admin is distinct from p_admin;
  if not found then raise insufficient_privilege; end if;
  if p_admin then
    insert into public.user_permissions(user_id,permission_id,is_allowed,granted_by)
    select p_member,id,true,actor from public.permissions where code in ('team.invite','team.permissions')
    on conflict(user_id,permission_id) do update set is_allowed=true,granted_by=actor,expires_at=null;
  else
    update public.user_permissions up set is_allowed=false,granted_by=actor,expires_at=null
    from public.permissions pm where up.permission_id=pm.id and up.user_id=p_member
      and pm.code in ('team.invite','team.permissions');
  end if;
  if not exists(select 1 from public.profiles p where p.is_admin and p.is_active
    and stage_operations.invitation_access(p.id,'team.permissions')
    and stage_operations.invitation_access(p.id,'team.invite')) then raise insufficient_privilege; end if;
  insert into public.audit_log(actor_id,action_type,entity_type,entity_id,description,new_values)
  values(actor,'team_admin_changed','profile',p_member,'Змінено адміністративний доступ',jsonb_build_object('is_admin',p_admin));
end;
$$;
revoke execute on function public.stage_v1_set_catalog_admin(uuid,boolean) from public,anon,authenticated;
grant execute on function public.stage_v1_set_catalog_admin(uuid,boolean) to authenticated;
commit;
