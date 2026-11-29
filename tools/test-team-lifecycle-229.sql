begin;
insert into auth.users(id,email,email_confirmed_at) values
 ('00000000-0000-4000-8000-000000009931','owner229@example.invalid',now()),
 ('00000000-0000-4000-8000-000000009932','clean229@example.invalid',now()),
 ('00000000-0000-4000-8000-000000009933','history229@example.invalid',now());
insert into public.roles(code,name) values('creative_producer','Manager'),('employee','Employee') on conflict do nothing;
insert into public.profiles(id,full_name,role_id,is_active,is_admin)
select u.id,'Synthetic profile',r.id,true,r.code='creative_producer' from auth.users u,public.roles r
where (u.id='00000000-0000-4000-8000-000000009931' and r.code='creative_producer')
or (u.id in ('00000000-0000-4000-8000-000000009932','00000000-0000-4000-8000-000000009933') and r.code='employee');
insert into public.permissions(code,name,module) values('team.invite','Invite','team'),('team.permissions','Permissions','team') on conflict do nothing;
insert into public.role_permissions(role_id,permission_id)
select r.id,p.id from public.roles r,public.permissions p where r.code='creative_producer' on conflict do nothing;

insert into auth.sessions(id,user_id,created_at,updated_at)
values ('00000000-0000-4000-8000-000000009934','00000000-0000-4000-8000-000000009932',now(),now());
insert into public.stage_tasks(owner_id,title,status) values('00000000-0000-4000-8000-000000009933','Retained task 229','done');
set local role authenticated;
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000009931';
select public.stage_v2_prepare_invitation('invite229@example.invalid','New employee',null,'Lighting','{}',null,null,false,false) as invite \gset
select public.stage_v3_delete_invitation(:'invite');
do $$ begin
  if public.stage_v3_member_dependencies('00000000-0000-4000-8000-000000009933')->>'stage_tasks.owner_id' <> '1'
    then raise exception 'Did not detect work history'; end if;
  begin
    perform public.stage_v3_delete_member('00000000-0000-4000-8000-000000009933');
    raise exception 'Deleted worker with work history';
  exception when foreign_key_violation then null; end;
  begin
    perform public.stage_v3_delete_member(auth.uid());
    raise exception 'Self deletion allowed';
  exception when insufficient_privilege then null; end;
end $$;
select public.stage_v3_delete_member('00000000-0000-4000-8000-000000009932');
reset role;
do $$ begin
  if exists(select 1 from auth.users where id='00000000-0000-4000-8000-000000009932')
    or exists(select 1 from auth.sessions where id='00000000-0000-4000-8000-000000009934')
    or exists(select 1 from public.profiles where id='00000000-0000-4000-8000-000000009932')
    or exists(select 1 from public.user_invitations where email='invite229@example.invalid')
    or not exists(select 1 from public.stage_tasks where title='Retained task 229')
    or not exists(select 1 from public.audit_log where action_type='team_member_deleted'
      and entity_id='00000000-0000-4000-8000-000000009932')
    then raise exception 'Incomplete deletion or lost history'; end if;
end $$;
rollback;
