begin;
insert into auth.users(id,email,email_confirmed_at) values
 ('00000000-0000-4000-8000-000000009961','leader-history@example.invalid',now()),
 ('00000000-0000-4000-8000-000000009962','worker-history@example.invalid',now());
insert into public.roles(code,name) values('creative_producer','Manager'),('employee','Worker') on conflict do nothing;
insert into public.profiles(id,full_name,role_id,is_active,is_admin)
select u.id,'Synthetic history',r.id,true,r.code='creative_producer'
from auth.users u,public.roles r
where (u.id='00000000-0000-4000-8000-000000009961' and r.code='creative_producer')
   or (u.id='00000000-0000-4000-8000-000000009962' and r.code='employee');
insert into public.permissions(code,name,module) values('team.invite','Invite','team'),('team.permissions','Permissions','team') on conflict do nothing;
insert into public.role_permissions(role_id,permission_id)
select r.id,p.id from public.roles r,public.permissions p where r.code='creative_producer' on conflict do nothing;

insert into public.stage_tasks(owner_id,title,status)
values('00000000-0000-4000-8000-000000009962','History retained','todo');
insert into public.audit_log(actor_id,action_type,entity_type,description)
values('00000000-0000-4000-8000-000000009962','test_hist_member','profile','Previous action retained');

set local role authenticated;
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000009961';
do $$ begin
  begin
    perform public.stage_v3_delete_member('00000000-0000-4000-8000-000000009962');
    raise exception 'Active assignment lost on deletion';
  exception when foreign_key_violation then null;end;
end $$;
reset role;
update public.stage_tasks set status='done' where title='History retained';
set local role authenticated;
select public.stage_v3_delete_member('00000000-0000-4000-8000-000000009962');
reset role;
do $$ begin
  if exists(select 1 from public.profiles where id='00000000-0000-4000-8000-000000009962')
    or exists(select 1 from auth.users where id='00000000-0000-4000-8000-000000009962')
    or not exists(select 1 from public.stage_tasks where title='History retained'
      and owner_id='00000000-0000-4000-8000-000000009962')
    or not exists(select 1 from public.audit_log where action_type='test_hist_member'
      and actor_id='00000000-0000-4000-8000-000000009962')
    or not exists(select 1 from stage_operations.team_history_identity
      where id='00000000-0000-4000-8000-000000009962' and retired_at is not null) then
    raise exception 'Retirement failed to preserve identity and history'; end if;
  begin
    update public.stage_tasks set status='todo' where title='History retained';
    raise exception 'Completed task reopened for a deleted account';
  exception when foreign_key_violation then null; end;
end $$;
rollback;
