begin;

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
      from (select id,email,status,created_at,expires_at,delivery_state,delivery_error,archived_at, onboarding->>'name' as name, onboarding->>'job' as job from public.user_invitations where (invited_by=auth.uid() or stage_operations.team_lead_admin(auth.uid())) and onboarding is not null order by created_at desc limit 50) i)
  );
end;
$$;

commit;
