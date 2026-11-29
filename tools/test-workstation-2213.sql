-- PostgreSQL integration test. All fixtures and writes are rolled back.
\set ON_ERROR_STOP on
begin;
insert into auth.users(id,email,email_confirmed_at) values
 ('00000000-0000-4000-8100-000000000001','author-2213@example.invalid',now()),
 ('00000000-0000-4000-8100-000000000002','issuer-2213@example.invalid',now()),
 ('00000000-0000-4000-8100-000000000003','worker-2213@example.invalid',now()),
 ('00000000-0000-4000-8100-000000000004','other-2213@example.invalid',now());
insert into public.profiles(id,full_name,role_id,is_admin,is_active)
select u.id,'Fixture Stage Base 2213',r.id,r.code='creative_producer',true
from auth.users u join public.roles r on r.code=case when u.email like 'author-2213@%' or u.email like 'issuer-2213@%'
 then 'creative_producer' else 'employee' end where u.email like '%-2213@example.invalid';
insert into public.permissions(code,name,module) values
 ('assets.view','View','assets'),('assets.edit','Edit','assets'),('team.manage','Manage','team'),
 ('team.invite','Invite','team'),('team.permissions','Permissions','team')
on conflict(code) do nothing;
insert into public.role_permissions(role_id,permission_id)
select r.id,p.id from public.roles r cross join public.permissions p
where r.code='creative_producer' and p.code in ('assets.view','assets.edit','team.manage','team.invite','team.permissions')
on conflict do nothing;
insert into public.shows(id,name,status) values ('00000000-0000-4000-8100-000000000010','Synthetic 2213 show','active');
insert into public.warehouses(id,name) values ('00000000-0000-4000-8100-000000000020','Synthetic 2213 warehouse');
insert into public.user_show_access(user_id,show_id,granted_by)
select id,'00000000-0000-4000-8100-000000000010','00000000-0000-4000-8100-000000000001'
from public.profiles where id in ('00000000-0000-4000-8100-000000000003','00000000-0000-4000-8100-000000000004');
insert into public.assets(id,inventory_number,name,show_id,warehouse_id,location_type)
values ('00000000-0000-4000-8100-000000000030','TEST-2213-1','Synthetic archive candidate',
 '00000000-0000-4000-8100-000000000010','00000000-0000-4000-8100-000000000020','warehouse');

set local role authenticated;
set local request.jwt.claim.sub='00000000-0000-4000-8100-000000000003';
insert into public.stage_tasks(title,priority) values ('Self-assigned fixture','medium') returning id as personal \gset
select set_config('test.personal',:'personal',true);
do $$ begin
 if not exists(select 1 from public.stage_tasks t join public.stage_task_participants(array[current_setting('test.personal')::bigint]) p
   on p.task_id=t.id where t.id=current_setting('test.personal')::bigint and t.owner_id=auth.uid()
   and t.created_by=auth.uid() and p.issuer_name=p.assignee_name)
 then raise exception 'Self-assigned task failed'; end if;
 begin
  perform public.stage_assign_task_with_issuer('00000000-0000-4000-8100-000000000010',
   '00000000-0000-4000-8100-000000000002','00000000-0000-4000-8100-000000000004','Unauthorized assignment',null,'medium',null,null);
  raise exception 'An employee without assignment permission assigned a task';
 exception when insufficient_privilege then null; end;
end $$;
reset role;
insert into public.user_permissions(user_id,permission_id,is_allowed,granted_by)
select '00000000-0000-4000-8100-000000000001',id,false,'00000000-0000-4000-8100-000000000002'
from public.permissions where code='tasks.assign_on_behalf';
set local role authenticated;
set local request.jwt.claim.sub='00000000-0000-4000-8100-000000000001';
do $$ begin
 begin
  perform public.stage_assign_task_with_issuer('00000000-0000-4000-8100-000000000010',
   '00000000-0000-4000-8100-000000000002','00000000-0000-4000-8100-000000000003','Unauthorized issuer',null,'medium',null,null);
  raise exception 'A forbidden issuer was accepted';
 exception when insufficient_privilege then null; end;
end $$;
reset role;
delete from public.user_permissions where user_id='00000000-0000-4000-8100-000000000001'
 and permission_id=(select id from public.permissions where code='tasks.assign_on_behalf');
set local role authenticated;
select public.stage_assign_task_with_issuer('00000000-0000-4000-8100-000000000010',
 '00000000-0000-4000-8100-000000000002','00000000-0000-4000-8100-000000000003',
 'Three independent identities',null,'medium',null,null) as task \gset
select set_config('test.task',:'task',true);
select updated_at as version from public.stage_tasks where id=:'task' \gset
select public.stage_reassign_task(:'task','00000000-0000-4000-8100-000000000004',:'version');
set local request.jwt.claim.sub='00000000-0000-4000-8100-000000000004';
update public.stage_tasks set status='doing' where id=:'task';
update public.stage_tasks set status='review' where id=:'task';
do $$ begin
 begin
  update public.stage_tasks set status='done' where id=current_setting('test.task')::bigint;
  raise exception 'Assignee bypassed review';
 exception when insufficient_privilege then null; end;
end $$;
set local request.jwt.claim.sub='00000000-0000-4000-8100-000000000002';
select public.stage_decide_team_task(:'task',true,null);
select updated_at as completed_version from public.stage_tasks where id=:'task' \gset
select public.stage_archive_task(:'task',true,:'completed_version');
select updated_at as archived_version from public.stage_tasks where id=:'task' \gset
set local request.jwt.claim.sub='00000000-0000-4000-8100-000000000004';
do $$ begin
 if exists(select 1 from public.stage_tasks where id=current_setting('test.task')::bigint) then
  raise exception 'Archived task leaks to assignee'; end if;
 begin
  perform public.stage_archive_task(current_setting('test.task')::bigint,false,now());
  raise exception 'Assignee restored an archived task without permission';
 exception when insufficient_privilege then null; end;
end $$;
set local request.jwt.claim.sub='00000000-0000-4000-8100-000000000002';
select public.stage_archive_task(:'task',false,:'archived_version');
reset role;
do $$ begin
 if not exists(select 1 from public.stage_tasks t where t.id=current_setting('test.task')::bigint
     and t.created_by='00000000-0000-4000-8100-000000000001'
     and t.assigned_by='00000000-0000-4000-8100-000000000002'
     and t.owner_id='00000000-0000-4000-8100-000000000004' and t.archived_at is null and t.status='done')
  or not exists(select 1 from public.stage_task_history where task_id=current_setting('test.task')::bigint
    and changes#>>'{before,owner_id}'='00000000-0000-4000-8100-000000000003'
    and changes#>>'{after,owner_id}'='00000000-0000-4000-8100-000000000004')
  or not exists(select 1 from public.notifications where recipient_id='00000000-0000-4000-8100-000000000002' and notification_type='task_done')
  or (select count(*) from public.notifications where recipient_id in (
    '00000000-0000-4000-8100-000000000002','00000000-0000-4000-8100-000000000003','00000000-0000-4000-8100-000000000004')
    and notification_type='task_reassigned')<>3
  or not exists(select 1 from public.notifications where recipient_id='00000000-0000-4000-8100-000000000002' and notification_type='task_review_requested')
  or not exists(select 1 from public.notifications where recipient_id='00000000-0000-4000-8100-000000000003' and notification_type='task_assigned')
  then raise exception 'Task history, identities or notification missing'; end if;
end $$;

insert into public.user_permissions(user_id,permission_id,is_allowed,granted_by)
select '00000000-0000-4000-8100-000000000002',id,false,'00000000-0000-4000-8100-000000000001'
from public.permissions where code='tasks.read';
set local role authenticated;
do $$ begin
 if exists(select 1 from public.stage_tasks where id=current_setting('test.task')::bigint) or
    exists(select 1 from public.stage_task_participants(array[current_setting('test.task')::bigint])) or
    exists(select 1 from public.stage_task_assignee_names(array[current_setting('test.task')::bigint]))
 then raise exception 'Task denial leaks participant information'; end if;
end $$;
reset role;

set local role authenticated;
set local request.jwt.claim.sub='00000000-0000-4000-8100-000000000001';
select public.stage_v4_set_member_admin('00000000-0000-4000-8100-000000000003',true)->>'admin' as admin_granted;
select public.stage_v4_set_member_admin('00000000-0000-4000-8100-000000000003',false)->>'admin' as admin_revoked;
select public.stage_request_asset_archive('00000000-0000-4000-8100-000000000030',null,
 '00000000-0000-4000-8100-000000000002','Помилково створена позиція') as request \gset
select set_config('test.archive',:'request',true);
do $$ begin
 if (select is_archived from public.assets where id='00000000-0000-4000-8100-000000000030') is distinct from false
 then raise exception 'Pending request changed the catalog'; end if;
 begin
  perform public.stage_decide_asset_archive(current_setting('test.archive')::uuid,true,null);
  raise exception 'Requester can approve';
 exception when insufficient_privilege then null; end;
end $$;
reset role;
set local role service_role;
select e->>'token' as link from jsonb_array_elements(public.stage_claim_asset_archive_mail()) e where e->>'id'=:'request' \gset
reset role;
select set_config('test.link',:'link',true) is not null;
set local role authenticated;
set local request.jwt.claim.sub='00000000-0000-4000-8100-000000000003';
do $$ begin
 begin
  perform public.stage_get_asset_archive(current_setting('test.archive')::uuid,current_setting('test.link'));
  raise exception 'The approval link granted access to the wrong recipient';
 exception when insufficient_privilege then null; end;
end $$;
set local request.jwt.claim.sub='00000000-0000-4000-8100-000000000002';
do $$ begin
 if public.stage_get_asset_archive(current_setting('test.archive')::uuid,current_setting('test.link'))->>'status'
    is distinct from 'pending' then raise exception 'The valid approval link did not open the pending request'; end if;
end $$;
do $$ begin
 begin
  perform public.stage_get_asset_archive(current_setting('test.archive')::uuid,'wrong-token');
  raise exception 'Invalid token accepted';
 exception when insufficient_privilege then null; end;
end $$;
do $$ begin
 begin
   perform public.stage_decide_asset_archive(current_setting('test.archive')::uuid,true,current_setting('test.link'));
   raise exception 'Approval bypassed an active inspection';
 exception when check_violation then null; end;
end $$;
reset role;
-- Synthetic completion only, to exercise an archive with no open operations.
update public.inspections set status='completed' where asset_id='00000000-0000-4000-8100-000000000030';
set local role authenticated;
reset role;
update stage_operations.asset_archive_requests set link_expires_at=now()-interval '1 second' where id=:'request';
set local role authenticated;
do $$ begin
 begin
   perform public.stage_get_asset_archive(current_setting('test.archive')::uuid,current_setting('test.link'));
   raise exception 'Expired token is still accepted';
 exception when insufficient_privilege then null; end;
end $$;
reset role;
update stage_operations.asset_archive_requests set link_expires_at=now()+interval '1 hour' where id=:'request';
set local role authenticated;
select public.stage_decide_asset_archive(:'request',true,:'link');
do $$ begin
 begin
  perform public.stage_get_asset_archive(current_setting('test.archive')::uuid,current_setting('test.link'));
  raise exception 'Consumed link still opens the decision form';
 exception when insufficient_privilege then null; end;
end $$;
reset role;
do $$ begin
 if not exists(select 1 from public.assets where id='00000000-0000-4000-8100-000000000030' and is_archived)
 or not exists(select 1 from public.audit_log where entity_id=current_setting('test.archive')::uuid and action_type='asset_archive_decided')
 then raise exception 'Approved asset was deleted or archive history is absent'; end if;
end $$;

insert into stage_operations.import_batches(source_sha256,created_by)
 values(repeat('a',64),'00000000-0000-4000-8100-000000000001');
insert into stage_operations.import_items(source_sha256,source_row,inventory_number,payload)
 values(repeat('a',64),1,'IMPORT-2213-1','{"name":"Synthetic import archive"}') returning id as source \gset
select set_config('test.source',:'source',true);
set local role authenticated;
set local request.jwt.claim.sub='00000000-0000-4000-8100-000000000001';
select public.stage_request_asset_archive(null,:'source','00000000-0000-4000-8100-000000000002','Дубль у джерелі') as draft \gset
set local request.jwt.claim.sub='00000000-0000-4000-8100-000000000002';
select public.stage_decide_asset_archive(:'draft',false,null);
set local request.jwt.claim.sub='00000000-0000-4000-8100-000000000001';
select public.stage_request_asset_archive(null,:'source','00000000-0000-4000-8100-000000000002','Підтверджений дубль') as staged \gset
set local request.jwt.claim.sub='00000000-0000-4000-8100-000000000002';
select public.stage_decide_asset_archive(:'staged',true,null);
reset role;
do $$ begin
 if not exists(select 1 from stage_operations.import_items where id=current_setting('test.source')::bigint)
  or stage_operations.catalog_import_current(current_setting('test.source')::bigint) is not null
 then raise exception 'Archived import was deleted or remains active'; end if;
end $$;
rollback;
