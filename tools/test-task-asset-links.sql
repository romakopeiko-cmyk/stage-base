begin;

insert into auth.users(id,email) values
 ('00000000-0000-4000-8000-000000008101','task-link-author@example.invalid'),
 ('00000000-0000-4000-8000-000000008102','task-link-assignee@example.invalid'),
 ('00000000-0000-4000-8000-000000008103','task-link-other@example.invalid');
insert into public.roles(code,name) values ('creative_producer','Test producer'),('employee','Test employee') on conflict(code) do nothing;
insert into public.profiles(id,full_name,role_id,is_admin,is_active)
select u.id,'Synthetic user',r.id,false,true from auth.users u cross join public.roles r where
(u.id='00000000-0000-4000-8000-000000008101' and r.code='creative_producer')
or (u.id in ('00000000-0000-4000-8000-000000008102','00000000-0000-4000-8000-000000008103') and r.code='employee');
insert into public.permissions(code,name,module) values ('team.manage','Manage team','team'),('assets.view','Read assets','assets') on conflict(code) do nothing;
insert into public.role_permissions(role_id,permission_id)
select r.id,p.id from public.roles r cross join public.permissions p
where r.code='creative_producer' and p.code in ('team.manage','assets.view') on conflict do nothing;

insert into public.shows(id,name,status) values ('00000000-0000-4000-8000-000000008104','Test show','active');
insert into public.warehouses(id,name) values ('00000000-0000-4000-8000-000000008105','Test warehouse');
insert into public.assets(id,inventory_number,name,show_id,original_show_id,warehouse_id) values
 ('00000000-0000-4000-8000-000000008106','TEST-ASSET-LINK-1','Synthetic set',
  '00000000-0000-4000-8000-000000008104','00000000-0000-4000-8000-000000008104','00000000-0000-4000-8000-000000008105');
insert into public.user_show_access(user_id,show_id,granted_by) values
 ('00000000-0000-4000-8000-000000008102','00000000-0000-4000-8000-000000008104','00000000-0000-4000-8000-000000008101'),
 ('00000000-0000-4000-8000-000000008103','00000000-0000-4000-8000-000000008104','00000000-0000-4000-8000-000000008101');
insert into public.user_permissions(user_id,permission_id,is_allowed,granted_by)
select user_id,p.id,true,'00000000-0000-4000-8000-000000008101' from public.permissions p
cross join (values ('00000000-0000-4000-8000-000000008102'::uuid),('00000000-0000-4000-8000-000000008103'::uuid)) users(user_id)
where p.code='assets.view';
insert into public.user_warehouse_access(user_id,warehouse_id,granted_by)
values ('00000000-0000-4000-8000-000000008103','00000000-0000-4000-8000-000000008105','00000000-0000-4000-8000-000000008101');

set local role authenticated;
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000008101';
select set_config('stage.test_task_asset','00000000-0000-4000-8000-000000008106',true);
insert into public.stage_tasks(title) values('Personal asset task') returning id as p_id \gset
select set_config('stage.test_personal_link',:'p_id',true);
insert into public.stage_task_assets(task_id,asset_id) values(:'p_id',current_setting('stage.test_task_asset')::uuid);
do $$ begin
  if not exists(select 1 from public.stage_task_assets) then raise exception 'Owner cannot see task asset'; end if;
  if not exists(select 1 from public.stage_task_history where changes->>'action'='asset_linked')
    then raise exception 'Missing immutable association history'; end if;
  begin
    insert into public.stage_task_assets(task_id,asset_id)
    values (current_setting('stage.test_personal_link')::bigint,current_setting('stage.test_task_asset')::uuid);
    raise exception 'Duplicate link was accepted';
  exception when unique_violation then null; end;
end $$;
select public.stage_team_task_assign('00000000-0000-4000-8000-000000008104','00000000-0000-4000-8000-000000008102',
 'Team asset task',null,'high',null,null) as t_id \gset
select set_config('stage.test_team_link',:'t_id',true);

set local request.jwt.claim.sub='00000000-0000-4000-8000-000000008102';
update public.stage_tasks set status='doing' where id=:'t_id';
do $$ begin
  begin
    insert into public.stage_task_assets(task_id,asset_id)
    values (current_setting('stage.test_team_link')::bigint,current_setting('stage.test_task_asset')::uuid);
    raise exception 'Missing warehouse scope did not block association';
  exception when insufficient_privilege then null; end;
end $$;

reset role;
insert into public.user_warehouse_access(user_id,warehouse_id,granted_by)
values ('00000000-0000-4000-8000-000000008102','00000000-0000-4000-8000-000000008105','00000000-0000-4000-8000-000000008101');
set local role authenticated;
insert into public.stage_task_assets(task_id,asset_id) values (:'t_id',current_setting('stage.test_task_asset')::uuid);
update public.stage_tasks set status='review' where id=:'t_id';
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000008103';
do $$ begin
  if not exists(select 1 from public.assets where id=current_setting('stage.test_task_asset')::uuid)
    then raise exception 'Incorrect positive fixture for independent asset access'; end if;
  if exists(select 1 from public.stage_task_assets) then raise exception 'Task association leaked'; end if;
  begin
    insert into public.stage_task_assets(task_id,asset_id)
    values (current_setting('stage.test_team_link')::bigint,current_setting('stage.test_task_asset')::uuid);
    raise exception 'Unrelated employee could create an association';
  exception when insufficient_privilege then null; end;
end $$;
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000008101';
do $$ begin
 if not exists(select 1 from public.stage_task_assets where task_id=current_setting('stage.test_team_link')::bigint)
   then raise exception 'Reviewer cannot read permitted task asset'; end if;
end $$;
reset role;
delete from public.user_warehouse_access where user_id='00000000-0000-4000-8000-000000008102';
set local role authenticated;
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000008102';
do $$ begin
  if exists(select 1 from public.stage_task_assets) then raise exception 'Association accessible after scope revocation'; end if;
  if exists(select 1 from public.stage_task_history where changes::text like '%00000000-0000-4000-8000-000000008106%')
    then raise exception 'Asset identifier leaked through history'; end if;
end $$;

reset role;
do $$ begin
 if has_table_privilege('anon','public.stage_task_assets','SELECT')
   or has_table_privilege('authenticated','public.stage_task_assets','DELETE')
   or has_column_privilege('authenticated','public.stage_task_assets','linked_by','INSERT')
   then raise exception 'Unexpected association privileges'; end if;
end $$;
rollback;
