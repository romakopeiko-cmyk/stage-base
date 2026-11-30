\set ON_ERROR_STOP on
begin;

insert into auth.users(id,email,email_confirmed_at)
select ('00000000-0000-4000-8200-00000000000'||n)::uuid,'test-2214-'||n||'@example.invalid',now()
from generate_series(1,6) n;
insert into public.profiles(id,full_name,role_id,is_active)
select u.id,'Синтетичний працівник '||right(u.id::text,1),r.id,right(u.id::text,1)<>'5'
from auth.users u cross join public.roles r where u.email like 'test-2214-%' and r.code='employee';

insert into public.user_permissions(user_id,permission_id,is_allowed,granted_by)
select member::uuid,p.id,allowed,'00000000-0000-4000-8200-000000000001'
from (values
 ('00000000-0000-4000-8200-000000000001','tasks.assign',false),
 ('00000000-0000-4000-8200-000000000001','tasks.assign_on_behalf',false),
 ('00000000-0000-4000-8200-000000000004','tasks.create',false),
 ('00000000-0000-4000-8200-000000000006','tasks.read',false)
) v(member,code,allowed)
join public.permissions p on p.code=v.code;

insert into public.shows(id,name,status)
values ('00000000-0000-4000-8200-000000000010','Синтетичне шоу А','active'),
       ('00000000-0000-4000-8200-000000000011','Синтетичне шоу Б','active');
insert into public.user_show_access(user_id,show_id,granted_by)
select id,'00000000-0000-4000-8200-000000000010','00000000-0000-4000-8200-000000000001'
from public.profiles where id in ('00000000-0000-4000-8200-000000000001','00000000-0000-4000-8200-000000000002','00000000-0000-4000-8200-000000000003');

set local role authenticated;
set local request.jwt.claim.sub='00000000-0000-4000-8200-000000000001';

do $$
begin
 if stage_operations.task_has_permission('tasks.assign') or public.has_permission('tasks.assign_on_behalf') then
   raise exception 'Creation test requires an ordinary employee without assignment rights';
 end if;
 if not exists(select 1 from jsonb_array_elements(public.stage_task_party_options(null)) p
     where p->>'id'='00000000-0000-4000-8200-000000000003')
   or exists(select 1 from jsonb_array_elements(public.stage_task_party_options(null)) p
     where p->>'id'='00000000-0000-4000-8200-000000000005') then
   raise exception 'Directory omitted an active participant or disclosed an inactive one';
 end if;
 begin
   perform public.stage_assign_task_with_issuer(null,'00000000-0000-4000-8200-000000000005',
     '00000000-0000-4000-8200-000000000003','Inactive issuer',null,'medium',null,null);
   raise exception 'Inactive issuer accepted';
 exception when insufficient_privilege then null; end;
 begin
   perform public.stage_assign_task_with_issuer('00000000-0000-4000-8200-000000000010','00000000-0000-4000-8200-000000000002',
     '00000000-0000-4000-8200-000000000004','Assignee outside show',null,'medium',null,null);
   raise exception 'Out-of-scope assignee accepted';
 exception when insufficient_privilege then null; end;
 begin
   perform public.stage_task_party_options('00000000-0000-4000-8200-000000000011');
   raise exception 'Directory bypassed show access';
 exception when insufficient_privilege then null; end;
end $$;

select public.stage_assign_task_with_issuer(null,'00000000-0000-4000-8200-000000000002',
 '00000000-0000-4000-8200-000000000003','Без шоу',null,'medium',null,null) as task \gset
select set_config('test.task_2214',:'task',true);
select public.stage_assign_task_with_issuer('00000000-0000-4000-8200-000000000010',
 '00000000-0000-4000-8200-000000000002','00000000-0000-4000-8200-000000000003',
 'У межах шоу',null,'medium',null,null) as scoped \gset
select public.stage_assign_task_with_issuer(null,'00000000-0000-4000-8200-000000000001',
 '00000000-0000-4000-8200-000000000001','Особисте завдання',null,'medium',null,null) as self \gset
update public.stage_tasks set title='Редаговане особисте завдання',status='done' where id=:'self';
insert into public.stage_task_steps(task_id,title) values (:'task','Матеріал від автора');
insert into storage.objects(bucket_id,name) values ('stage-task-files',:'task'||
 '/00000000-0000-4000-8200-000000000001/00000000-0000-4000-8200-000000000099-test.pdf');

do $$
begin
 if not exists(select 1 from public.stage_tasks where id=current_setting('test.task_2214')::bigint
   and created_by=auth.uid() and assigned_by='00000000-0000-4000-8200-000000000002'
   and owner_id='00000000-0000-4000-8200-000000000003')
 or not exists(select 1 from public.stage_task_history where task_id=current_setting('test.task_2214')::bigint
   and actor_id=auth.uid() and changes->'before'='null'::jsonb)
 then raise exception 'Author, issuer, assignee or audit record missing'; end if;
 begin
   update public.stage_tasks set created_by='00000000-0000-4000-8200-000000000002'
    where id=current_setting('test.task_2214')::bigint;
   raise exception 'Creator spoofing accepted';
 exception when insufficient_privilege then null; end;
end $$;

set local request.jwt.claim.sub='00000000-0000-4000-8200-000000000004';
do $$
begin
 if exists(select 1 from public.stage_tasks where id=current_setting('test.task_2214')::bigint)
  or exists(select 1 from public.stage_task_participants(array[current_setting('test.task_2214')::bigint]))
  or exists(select 1 from public.stage_task_steps where task_id=current_setting('test.task_2214')::bigint)
 then raise exception 'Unrelated employee saw private task data'; end if;
 begin
   perform public.stage_task_party_options(null);
   raise exception 'An employee without creation or assignment rights opened the directory';
 exception when insufficient_privilege then null; end;
end $$;
set local request.jwt.claim.sub='00000000-0000-4000-8200-000000000003';
update public.stage_tasks set status='doing' where id=:'task';
update public.stage_tasks set status='review' where id=:'task';
do $$
begin
 if not exists(select 1 from storage.objects where bucket_id='stage-task-files' and
    split_part(name,'/',1)=current_setting('test.task_2214')) then raise exception 'Assignee cannot read author attachment'; end if;
 begin
   perform public.stage_decide_team_task(current_setting('test.task_2214')::bigint,true,null);
   raise exception 'Assignee approved own result';
 exception when insufficient_privilege then null; end;
end $$;
set local request.jwt.claim.sub='00000000-0000-4000-8200-000000000002';
select public.stage_decide_team_task(:'task',false,'Потрібне уточнення');
set local request.jwt.claim.sub='00000000-0000-4000-8200-000000000003';
update public.stage_tasks set status='review' where id=:'task';
set local request.jwt.claim.sub='00000000-0000-4000-8200-000000000002';
select public.stage_decide_team_task(:'task',true,null);

reset role;
do $$
begin
 if (select count(distinct recipient_id) from public.notifications
    where notification_type='task_assigned' and recipient_id in ('00000000-0000-4000-8200-000000000002','00000000-0000-4000-8200-000000000003'))<>2
 or not exists(select 1 from public.notifications where notification_type='task_done' and recipient_id='00000000-0000-4000-8200-000000000002')
 or not exists(select 1 from public.stage_task_comments where task_id=current_setting('test.task_2214')::bigint and body='Потрібне уточнення')
 then raise exception 'Notifications or review history missing'; end if;
end $$;
rollback;
