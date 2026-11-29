begin;

insert into auth.users(id,email,email_confirmed_at) values
 ('00000000-0000-4000-8000-000000009401','locations-admin@example.invalid',now()),
 ('00000000-0000-4000-8000-000000009402','locations-editor@example.invalid',now()),
 ('00000000-0000-4000-8000-000000009403','locations-viewer@example.invalid',now());
insert into public.roles(code,name) values ('creative_producer','Test producer'),('employee','Test worker') on conflict(code) do nothing;
insert into public.profiles(id,full_name,role_id,is_active,is_admin)
select u.id,'Test team member',r.id,true,r.code='creative_producer'
from auth.users u cross join public.roles r
where (u.id='00000000-0000-4000-8000-000000009401' and r.code='creative_producer')
   or (u.id in ('00000000-0000-4000-8000-000000009402','00000000-0000-4000-8000-000000009403') and r.code='employee');
insert into public.permissions(code,name,module) select c,c,split_part(c,'.',1)
from unnest(array['shows.view','warehouses.view','team.invite','team.permissions']) c on conflict(code) do nothing;
insert into public.role_permissions(role_id,permission_id)
select r.id,p.id from public.roles r cross join public.permissions p
where (r.code='creative_producer' and p.code in ('shows.view','shows.create','shows.edit','warehouses.view',
  'warehouses.create','warehouses.edit','team.invite','team.permissions'))
  or (r.code='employee' and p.code in ('shows.view','warehouses.view')) on conflict do nothing;

set local role authenticated;
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000009401';
select public.stage_save_show(null,null,'Test show','Description','planned','Venue','2027-01-01','2027-02-01',
  'https://media.example.invalid/show.png') as show_id \gset
select public.stage_save_warehouse(null,null,'Test warehouse','Warehouse description','mobile','Test address',null)
  as warehouse_id \gset
select set_config('stage.test_show',:'show_id',true),set_config('stage.test_warehouse',:'warehouse_id',true);

select public.stage_v1_save_catalog_member('00000000-0000-4000-8000-000000009402',null,true,
  array['shows.view','shows.create','shows.edit','warehouses.view','warehouses.create','warehouses.edit'],
  array[:'show_id'::uuid],array[:'warehouse_id'::uuid]);
select public.stage_v1_save_catalog_member('00000000-0000-4000-8000-000000009403',null,true,
  array['shows.view','warehouses.view'],array[:'show_id'::uuid],array[:'warehouse_id'::uuid]);
do $$ begin
  if not exists(select 1 from jsonb_array_elements(public.stage_v1_invitation_options()->'permissions') p where p->>'code'='shows.create')
    then raise exception 'Delegation option missing'; end if;
  perform public.stage_v1_prepare_invitation('future-locations-editor@example.invalid','Test future member',null,null,
    array['shows.create','warehouses.edit'],null,null);
end $$;
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000009402';
select public.stage_save_show(:'show_id',0,'Updated show','Edited description','active','Venue','2027-01-01','2027-02-01',null);
select public.stage_save_warehouse(:'warehouse_id',0,'Updated warehouse','Edited description','main','Updated address',null);
select public.stage_save_show(null,null,'Scoped new show',null,'planned',null,null,null,null) as scoped_show \gset
select public.stage_save_warehouse(null,null,'Scoped new warehouse',null,'mobile',null,null) as scoped_warehouse \gset
select set_config('stage.scoped_show',:'scoped_show',true),set_config('stage.scoped_warehouse',:'scoped_warehouse',true);

do $$
declare s uuid:=current_setting('stage.test_show')::uuid;
begin
  if not exists(select id from public.shows where id=current_setting('stage.scoped_show')::uuid and status='paused' and is_planned)
    or not exists(select id from public.warehouses where id=current_setting('stage.scoped_warehouse')::uuid)
    then raise exception 'The delegated creator lacks scope to the created rows'; end if;
  begin
    perform public.stage_save_show(s,0,'Stale attempt',null,'active',null,null,null,null);
    raise exception 'The stale write was accepted';
  exception when serialization_failure then null;
  end;
  begin
    perform public.stage_save_show(null,null,'Bad dates',null,'planned',null,'2027-01-02','2027-01-01',null);
    raise exception 'Invalid dates accepted';
  exception when invalid_parameter_value then null;
  end;
end $$;

set local request.jwt.claim.sub='00000000-0000-4000-8000-000000009403';
do $$
declare s uuid:=current_setting('stage.test_show')::uuid; w uuid:=current_setting('stage.test_warehouse')::uuid;
begin
  if not exists(select 1 from public.shows where id=s) or not exists(select 1 from public.warehouses where id=w) then
    raise exception 'The viewer fixture lacks read access';
  end if;
  if exists(select 1 from public.shows where id=current_setting('stage.scoped_show')::uuid) then
    raise exception 'New location leaked to another employee';
  end if;
  begin
    perform public.stage_save_show(s,1,'Unauthorized',null,'active',null,null,null,null);
    raise exception 'Viewer edited show';
  exception when insufficient_privilege then null; end;
  begin
    perform public.stage_save_warehouse(w,1,'Unauthorized',null,null,null,null);
    raise exception 'Viewer edited warehouse';
  exception when insufficient_privilege then null; end;
  begin
    perform public.stage_save_warehouse(null,null,'Unauthorized',null,null,null,null);
    raise exception 'Viewer created warehouse';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
delete from public.user_show_access where user_id='00000000-0000-4000-8000-000000009402' and show_id=:'show_id';
delete from public.user_warehouse_access where user_id='00000000-0000-4000-8000-000000009402' and warehouse_id=:'warehouse_id';
set local role authenticated;
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000009402';
do $$ begin
  begin
    perform public.stage_save_show(current_setting('stage.test_show')::uuid,1,'Out of scope',null,'active',null,null,null,null);
    raise exception 'Permission bypassed show scope';
  exception when insufficient_privilege then null; end;
  begin
    perform public.stage_save_warehouse(current_setting('stage.test_warehouse')::uuid,1,'Out of scope',null,null,null,null);
    raise exception 'Permission bypassed warehouse scope';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
do $$ begin
  if (select count(*) from public.audit_log where action_type in ('show_created','show_updated','warehouse_created','warehouse_updated'))<>6
    then raise exception 'Missing location change history'; end if;
  if has_function_privilege('anon','public.stage_save_show(uuid,integer,text,text,text,text,date,date,text)','execute')
    or has_column_privilege('authenticated','public.shows','name','update')
    or has_column_privilege('authenticated','public.warehouses','name','update') then
    raise exception 'Location editing grants allow a bypass';
  end if;
end $$;
rollback;
