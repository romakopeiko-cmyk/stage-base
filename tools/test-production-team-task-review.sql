begin;
insert into auth.users(id,email) values
 ('00000000-0000-4000-8000-000000007101','author@example.invalid'),
 ('00000000-0000-4000-8000-000000007102','assignee@example.invalid'),
 ('00000000-0000-4000-8000-000000007103','unrelated@example.invalid');
insert into public.roles(code,name) values ('creative_producer','Test producer'),('employee','Test employee') on conflict(code) do nothing;
insert into public.profiles(id,full_name,role_id,is_admin,is_active)
select u.id, case when u.id='00000000-0000-4000-8000-000000007102' then 'Assignee' else 'Test user' end, r.id,false,true
from auth.users u cross join public.roles r where
(u.id='00000000-0000-4000-8000-000000007101' and r.code='creative_producer')
or (u.id in ('00000000-0000-4000-8000-000000007102','00000000-0000-4000-8000-000000007103') and r.code='employee');
insert into public.permissions(code,name,module) values ('team.manage','Manage team','team') on conflict(code) do nothing;
insert into public.role_permissions(role_id,permission_id)
select r.id,p.id from public.roles r cross join public.permissions p
where r.code='creative_producer' and p.code='team.manage' on conflict do nothing;
insert into public.shows(id,name,status) values ('00000000-0000-4000-8000-000000007104','Test show','active');
insert into public.user_show_access(user_id,show_id,granted_by)
values ('00000000-0000-4000-8000-000000007102','00000000-0000-4000-8000-000000007104','00000000-0000-4000-8000-000000007101'),
 ('00000000-0000-4000-8000-000000007103','00000000-0000-4000-8000-000000007104','00000000-0000-4000-8000-000000007101');
insert into public.user_permissions(user_id,permission_id,is_allowed,granted_by)
select '00000000-0000-4000-8000-000000007103',id,true,'00000000-0000-4000-8000-000000007101'
from public.permissions where code='team.manage';

set local role authenticated;
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000007101';
select public.stage_team_task_assign('00000000-0000-4000-8000-000000007104','00000000-0000-4000-8000-000000007102',
 'Review fixture',null,'high',null,null) as fixture_task \gset
select set_config('stage.test_team_task',:'fixture_task',true);
do $$ begin
  if not exists(select 1 from public.stage_task_assignee_names(array[current_setting('stage.test_team_task')::bigint]) where name='Assignee')
    then raise exception 'Assigner name resolution failed'; end if;
end $$;

set local request.jwt.claim.sub='00000000-0000-4000-8000-000000007102';
update public.stage_tasks set status='doing' where id=:'fixture_task';
insert into public.stage_task_steps(task_id,title) values(:'fixture_task','Evidence captured');
update public.stage_task_steps set is_done=true where task_id=:'fixture_task';
insert into public.stage_task_comments(task_id,body) values(:'fixture_task','Assignee note');
insert into storage.objects(bucket_id,name)
values('stage-task-files',concat(:'fixture_task','/',auth.uid(),'/00000000-0000-4000-8000-000000007105-photo'));
do $$
declare t bigint:=current_setting('stage.test_team_task')::bigint;
begin
  begin
    update public.stage_tasks set status='done' where id=t;
    raise exception 'Assignee bypassed review';
  exception when insufficient_privilege then null; end;
  begin
    update public.stage_tasks set title='Changed' where id=t;
    raise exception 'Assignee overwrote source task';
  exception when insufficient_privilege then null; end;
end $$;
update public.stage_tasks set status='review' where id=:'fixture_task';

set local request.jwt.claim.sub='00000000-0000-4000-8000-000000007103';
do $$
declare t bigint:=current_setting('stage.test_team_task')::bigint;
begin
  if exists(select 1 from public.stage_tasks where id=t) or exists(select 1 from public.stage_task_steps where task_id=t)
    or exists(select 1 from public.stage_task_assignee_names(array[t]))
    or exists(select 1 from public.stage_task_comments where task_id=t)
    or exists(select 1 from storage.objects where bucket_id='stage-task-files' and split_part(name,'/',1)=t::text)
    then raise exception 'Unrelated user can read review evidence'; end if;
  begin
    insert into public.stage_task_comments(task_id,body) values(t,'Unauthorized comment');
    raise exception 'Unrelated user posted a comment';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.stage_task_steps(task_id,title) values(t,'Unauthorized step');
    raise exception 'Unrelated user inserted a step';
  exception when insufficient_privilege then null; end;
  begin
    insert into storage.objects(bucket_id,name) values('stage-task-files',concat(t,'/',auth.uid(),'/00000000-0000-4000-8000-000000007106-file'));
    raise exception 'Unrelated user uploaded a file';
  exception when insufficient_privilege then null; end;
  begin
    perform public.stage_decide_team_task(t,true);
    raise exception 'Unrelated user accepted review';
  exception when insufficient_privilege then null; end;
end $$;

set local request.jwt.claim.sub='00000000-0000-4000-8000-000000007101';
do $$
declare t bigint:=current_setting('stage.test_team_task')::bigint;
begin
  if not exists(select 1 from public.stage_task_steps where task_id=t and is_done)
    or not exists(select 1 from public.stage_task_comments where task_id=t and body='Assignee note')
    or not exists(select 1 from storage.objects where bucket_id='stage-task-files' and split_part(name,'/',1)=t::text)
    then raise exception 'Author cannot inspect evidence'; end if;
  begin
    insert into public.stage_task_steps(task_id,title) values(t,'Reviewer step');
    raise exception 'Reviewer changed the assignee checklist';
  exception when insufficient_privilege then null; end;
  perform public.stage_decide_team_task(t,false,'Needs work');
  if not exists(select 1 from public.stage_task_comments where task_id=t and body='Needs work')
    or not exists(select 1 from public.stage_tasks where id=t and status='doing')
    then raise exception 'Rejection was not recorded'; end if;
end $$;
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000007102';
update public.stage_tasks set status='review' where id=:'fixture_task';
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000007101';
select public.stage_decide_team_task(:'fixture_task',true);
do $$ begin
  if not exists(select 1 from public.stage_tasks where id=current_setting('stage.test_team_task')::bigint and status='done')
    then raise exception 'Review was not completed'; end if;
end $$;
reset role;
update public.profiles set is_active=false where id='00000000-0000-4000-8000-000000007102';
set local role authenticated;
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000007102';
do $$
declare t bigint:=current_setting('stage.test_team_task')::bigint;
begin
  if exists(select 1 from public.stage_task_steps where task_id=t)
    or exists(select 1 from public.stage_task_comments where task_id=t)
    or exists(select 1 from storage.objects where bucket_id='stage-task-files' and split_part(name,'/',1)=t::text)
    then raise exception 'Deactivated assignee can see evidence with the old session'; end if;
end $$;
rollback;
