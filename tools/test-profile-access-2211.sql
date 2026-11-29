-- Run against a disposable PostgreSQL using the application's Supabase migrations.
\set ON_ERROR_STOP on
begin;
insert into auth.users(id,email,email_confirmed_at) values
 ('00000000-0000-4000-8000-000000008801','access-lead@example.invalid',now()),
 ('00000000-0000-4000-8000-000000008802','access-worker@example.invalid',now()),
 ('00000000-0000-4000-8000-000000008803','access-delegate@example.invalid',now());
insert into public.profiles(id,full_name,role_id,is_admin,is_active,job_title)
select u.id,'Access test',r.id,u.id<>'00000000-0000-4000-8000-000000008802',true,'Чинна посада'
from auth.users u join public.roles r on r.code=case
  when u.id='00000000-0000-4000-8000-000000008801' then 'creative_producer' else 'employee' end
where u.email like 'access-%@example.invalid';
insert into public.permissions(code,name,module)
select code,code,split_part(code,'.',1) from unnest(array['assets.view','assets.edit','team.invite','team.permissions','writeoffs.authorize']) code
on conflict(code) do nothing;
insert into public.role_permissions(role_id,permission_id)
select r.id,p.id from public.roles r,public.permissions p where r.code='creative_producer' on conflict do nothing;
insert into public.user_permissions(user_id,permission_id,is_allowed,granted_by)
select '00000000-0000-4000-8000-000000008803',id,true,'00000000-0000-4000-8000-000000008801'
from public.permissions where code in ('assets.view','team.invite','team.permissions');
insert into public.shows(id,name) values ('00000000-0000-4000-8000-000000008810','Synthetic show');
insert into public.warehouses(id,name) values ('00000000-0000-4000-8000-000000008820','Synthetic warehouse');

set local role authenticated;
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000008802';
select set_config('test.before_stamp',public.stage_v3_profile_access_stamp()->>'revision',true);
do $$ begin
  begin
    perform public.stage_v3_save_member_access(auth.uid(),array['assets.edit'],'{}','{}');
    raise exception 'Self-elevation';
  exception when insufficient_privilege then null; end;
end $$;
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000008803';
do $$ begin
  begin
    perform public.stage_v3_save_member_access('00000000-0000-4000-8000-000000008802',array['assets.edit'],'{}','{}');
    raise exception 'Non-delegable permission accepted';
  exception when insufficient_privilege then null; end;
end $$;
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000008801';
select public.stage_v3_save_member_access('00000000-0000-4000-8000-000000008802',array['assets.view','assets.edit'],
  array['00000000-0000-4000-8000-000000008810']::uuid[],array['00000000-0000-4000-8000-000000008820']::uuid[]);
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000008802';
do $$ begin
  if not (public.has_permission('assets.view') and public.has_permission('assets.edit')
    and public.has_show_access('00000000-0000-4000-8000-000000008810')
    and public.has_warehouse_access('00000000-0000-4000-8000-000000008820'))
    or public.stage_v3_profile_access_stamp()->>'revision'=current_setting('test.before_stamp') then
    raise exception 'Current session did not see new permissions and scopes';
  end if;
end $$;
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000008801';
select public.stage_v2_member_state('00000000-0000-4000-8000-000000008802','inactive');
select public.stage_v3_save_member_access('00000000-0000-4000-8000-000000008802',array['assets.view'],'{}','{}');
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000008802';
do $$ begin
  if public.has_permission('assets.view') or (public.stage_v3_profile_access_stamp()->>'active')::boolean
    then raise exception 'Permission save reactivated member'; end if;
end $$;
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000008801';
select public.stage_v2_member_state('00000000-0000-4000-8000-000000008802','active');
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000008802';
do $$ begin
  if not public.has_permission('assets.view') or public.has_permission('assets.edit')
    or public.has_show_access('00000000-0000-4000-8000-000000008810')
    or public.has_warehouse_access('00000000-0000-4000-8000-000000008820') then
    raise exception 'Scopes or write permission remained after revocation';
  end if;
end $$;
reset role;
do $$ begin
 if not exists(select 1 from public.profiles where id='00000000-0000-4000-8000-000000008802' and job_title='Чинна посада')
   or (select count(*) from public.audit_log where entity_id='00000000-0000-4000-8000-000000008802' and action_type='team_access_changed')<>2
   or has_function_privilege('anon','public.stage_v3_profile_access_stamp()','EXECUTE')
   or has_function_privilege('anon','public.stage_v3_save_member_access(uuid,text[],uuid[],uuid[])','EXECUTE')
 then raise exception 'Job, audit or EXECUTE regression'; end if;
end $$;
rollback;
