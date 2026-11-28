begin;

insert into auth.users(id,email,email_confirmed_at) values
 ('00000000-0000-4000-8000-000000004511','personal-task-owner@example.invalid',now()),
 ('00000000-0000-4000-8000-000000004512','personal-task-other@example.invalid',now());
insert into public.roles(code,name) values ('employee','Employee') on conflict(code) do nothing;
insert into public.profiles(id,full_name,role_id,is_admin,is_active)
select u.id,'Test user',r.id,false,true from auth.users u cross join public.roles r
where u.id in ('00000000-0000-4000-8000-000000004511','00000000-0000-4000-8000-000000004512') and r.code='employee';

set local role authenticated;
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000004511';
insert into public.stage_tasks(title) values('Private checklist') returning id as task_id \gset
select set_config('app.test_task', :'task_id',true);
insert into public.stage_task_steps(task_id,title) values(:'task_id','Verify inventory');
insert into public.stage_task_comments(task_id,body) values(:'task_id','Test comment');
update public.stage_task_steps set is_done=true where task_id=:'task_id';
insert into storage.objects(bucket_id,name) values('stage-task-files',concat(:'task_id','/',auth.uid(),'/00000000-0000-4000-8000-000000004513-document.pdf'));

do $$ begin
  if not exists(select 1 from public.stage_task_steps where is_done) then raise exception 'Owner checklist denied'; end if;
  if not exists(select 1 from public.stage_task_comments) then raise exception 'Owner comments denied'; end if;
  if not exists(select 1 from storage.objects where bucket_id='stage-task-files') then raise exception 'Owner attachment denied'; end if;
  if not exists(select 1 from public.stage_task_history where task_id=current_setting('app.test_task')::bigint)
    then raise exception 'Task history unavailable'; end if;
end $$;

set local request.jwt.claim.sub='00000000-0000-4000-8000-000000004512';
do $$ begin
  if exists(select 1 from public.stage_task_steps) or exists(select 1 from public.stage_task_comments)
    or exists(select 1 from storage.objects where bucket_id='stage-task-files') then raise exception 'Cross-user access'; end if;
  begin
    insert into public.stage_task_steps(task_id,title) values(current_setting('app.test_task')::bigint,'Other employee');
    raise exception 'Other employee could add a checklist item';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.stage_task_comments(task_id,body) values(current_setting('app.test_task')::bigint,'Other employee');
    raise exception 'Other employee could comment';
  exception when insufficient_privilege then null; end;
  begin
    insert into storage.objects(bucket_id,name) values('stage-task-files',concat(current_setting('app.test_task'),'/',auth.uid(),'/00000000-0000-4000-8000-000000004514-document.pdf'));
    raise exception 'Other employee could upload a file';
  exception when insufficient_privilege then null; end;
  update public.stage_task_steps set is_done=false;
  if found then raise exception 'Other employee could change a checklist item'; end if;
end $$;

reset role;
update public.profiles set is_active=false where id='00000000-0000-4000-8000-000000004511';
set local role authenticated;
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000004511';
do $$ begin
  if exists(select 1 from public.stage_task_steps)
    or exists(select 1 from public.stage_task_comments)
    or exists(select 1 from storage.objects where bucket_id='stage-task-files') then raise exception 'Deactivated token retained access'; end if;
end $$;
reset role;
do $$ begin
  if has_table_privilege('anon','public.stage_task_steps','SELECT') or has_table_privilege('anon','public.stage_task_comments','SELECT')
    or exists(select 1 from storage.buckets where id='stage-task-files' and public) then raise exception 'Unexpected public access'; end if;
end $$;

rollback;
