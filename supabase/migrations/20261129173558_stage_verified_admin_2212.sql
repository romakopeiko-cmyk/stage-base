begin;

create function public.stage_v4_set_member_admin(p_member uuid,p_admin boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor uuid:=auth.uid();
  saved boolean;
  invitations boolean;
  permissions boolean;
begin
  perform pg_catalog.pg_advisory_xact_lock(25110281);
  if actor is null or p_member is null or p_member=actor or p_admin is null
    or not stage_operations.team_lead_admin(actor)
    or not stage_operations.team_employee_visible(p_member) then
    raise insufficient_privilege;
  end if;

  select p.is_admin into saved from public.profiles p
  join public.roles r on r.id=p.role_id
  where p.id=p_member and p.is_active and p.team_removed_at is null and r.code='employee'
  for update of p;
  if not found then raise insufficient_privilege; end if;

  if saved is distinct from p_admin then
    perform public.stage_v1_set_catalog_admin(p_member,p_admin);
    select p.is_admin into strict saved from public.profiles p where p.id=p_member;
  end if;

  invitations:=stage_operations.invitation_access(p_member,'team.invite');
  permissions:=stage_operations.invitation_access(p_member,'team.permissions');
  if saved is distinct from p_admin or invitations is distinct from p_admin
    or permissions is distinct from p_admin then
    raise exception 'Адміністративні права не узгоджені.' using errcode='23514';
  end if;
  return jsonb_build_object('id',p_member,'admin',saved,
    'can_invite',invitations,'can_manage_permissions',permissions);
end;
$$;

revoke execute on function public.stage_v4_set_member_admin(uuid,boolean) from public,anon,authenticated;
grant execute on function public.stage_v4_set_member_admin(uuid,boolean) to authenticated;

notify pgrst, 'reload schema';

commit;
