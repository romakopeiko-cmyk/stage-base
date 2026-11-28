begin;
insert into auth.users(id,email) values
 ('00000000-0000-4000-8000-000000002001','creative@example.invalid'),
 ('00000000-0000-4000-8000-000000002002','clerk@example.invalid'),
 ('00000000-0000-4000-8000-000000002003','reader@example.invalid');
insert into public.roles(code,name) values ('creative_producer','Fixture creative'),('warehouse_manager','Fixture clerk'),('employee','Fixture reader');
insert into public.profiles(id,full_name,role_id,is_active)
select fixture.id::uuid,r.name,r.id,true from (values
 ('00000000-0000-4000-8000-000000002001','creative_producer'),
 ('00000000-0000-4000-8000-000000002002','warehouse_manager'),
 ('00000000-0000-4000-8000-000000002003','employee')) fixture(id,code) join public.roles r on r.code=fixture.code;
insert into public.permissions(code,name,module) values ('assets.view','View','assets'),('assets.create','Create','assets'),('assets.edit','Edit','assets');
insert into public.role_permissions(role_id,permission_id)
select r.id,p.id from public.roles r cross join public.permissions p
where p.code='assets.view' or r.code='warehouse_manager' or (p.code='assets.edit' and r.code='creative_producer');
insert into public.shows(id,name) values ('00000000-0000-4000-8000-000000002004','Fixture show');
insert into public.warehouses(id,name) values ('00000000-0000-4000-8000-000000002005','Fixture warehouse');
insert into stage_operations.import_batches(source_sha256,created_by)
values (repeat('a',64),'00000000-0000-4000-8000-000000002001');
insert into stage_operations.import_items(source_sha256,source_row,inventory_number,payload)
values (repeat('a',64),'Fixture:1','FIX-2001','{"name":"Аэрограф AB-123","show_hint":"Fixture show","quantity":null,"tracking_type":null,"original":{"cost":"never returned"}}');
set local role authenticated;
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000002001';
do $$
declare record jsonb:=public.stage_import_catalog_page()->0;
begin
  if record->>'show_id' is distinct from '00000000-0000-4000-8000-000000002004'
     or record->>'name' is distinct from 'Аерограф AB-123'
     or record->>'quantity' is not null or record->>'tracking_type' is not null
     or record ? 'original' then raise exception 'Preview did not preserve source or privacy'; end if;
end;
$$;
do $$
declare row jsonb; id bigint;
begin
 id:=(public.stage_import_catalog_page()->0->>'import_id')::bigint;
 row:=public.stage_edit_import_catalog_item(id,'{"name":"Уточнений реквізит","material":"Дерево","width_cm":"42.5","tags":["сцена"]}');
 if row->>'name' is distinct from 'Уточнений реквізит' or row->>'quantity' is not null
   or row->>'width_cm' is distinct from '42.5'
   or jsonb_array_length(public.stage_import_catalog_history(id))<>1 then raise exception 'Draft not preserved'; end if;
 begin
  perform public.stage_edit_import_catalog_item(id,'{"condition":"good"}');
  raise exception 'Draft could change verification status';
 exception when invalid_parameter_value then null; end;
end $$;
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000002003';
do $$ begin
  if jsonb_array_length(public.stage_import_catalog_page())<>0 then raise exception 'Restricted actor saw ambiguous warehouse'; end if;
end $$;
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000002002';
do $$
declare item bigint:=(public.stage_import_catalog_page()->0->>'import_id')::bigint;
warehouse constant uuid:='00000000-0000-4000-8000-000000002005';
show_id constant uuid:='00000000-0000-4000-8000-000000002004';
asset uuid;
begin
  asset:=public.stage_resolve_catalog_import(item,warehouse,'set',1,'компл.',show_id);
  if asset is null or asset is distinct from public.stage_resolve_catalog_import(item,warehouse,'set',1,'компл.',show_id)
     or jsonb_array_length(public.stage_import_catalog_page())<>0 then raise exception 'Import was not linked exactly once'; end if;
end;
$$;
reset role;
do $$ begin
 if not exists(select from public.assets where inventory_number='FIX-2001'
    and show_id='00000000-0000-4000-8000-000000002004' and condition='unverified' and tracking_type='set'
    and material='Дерево' and width_cm=42.5 and name='Уточнений реквізит' and tags=array['сцена']) then
    raise exception 'Incorrect final card';
 end if;
 if not exists(select from stage_operations.import_items where payload->>'name'='Аэрограф AB-123' and asset_id is not null)
    or not exists(select from public.audit_log where action_type='import_draft_edited') then
   raise exception 'Lost original payload or draft history';
 end if;
end $$;
rollback;
