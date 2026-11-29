begin;
do $$ begin
  if has_column_privilege('authenticated','public.assets','physical_show_id','select')
    then raise exception 'Raw physical show is exposed on the assets route'; end if;
end $$;
insert into auth.users(id,email) values
 ('00000000-0000-4000-8000-000000009501','browse-owner@example.invalid'),
 ('00000000-0000-4000-8000-000000009502','browse-other@example.invalid');
insert into public.roles(code,name) values ('creative_producer','Browse owner'),('employee','Browse restricted') on conflict(code) do nothing;
insert into public.profiles(id,full_name,role_id,is_active)
select u.id,'Browse fixture',r.id,true from auth.users u cross join public.roles r
where (u.id='00000000-0000-4000-8000-000000009501' and r.code='creative_producer')
   or (u.id='00000000-0000-4000-8000-000000009502' and r.code='employee');
insert into public.permissions(code,name,module) values ('assets.view','View','assets'),('shows.view','View show','shows') on conflict(code) do nothing;
insert into public.role_permissions(role_id,permission_id)
select r.id,p.id from public.roles r cross join public.permissions p
where r.code in ('creative_producer','employee') and p.code in ('assets.view','shows.view') on conflict do nothing;
insert into public.shows(id,name) values ('00000000-0000-4000-8000-000000009503','Fixture show'),
  ('00000000-0000-4000-8000-000000009507','Physical destination');
insert into public.warehouses(id,name) values ('00000000-0000-4000-8000-000000009504','Fixture warehouse');
insert into public.assets(id,name,inventory_number,warehouse_id,show_id,original_show_id,tracking_type,condition,quantity)
values ('00000000-0000-4000-8000-000000009505','Fixture consumable','BROWSE-1',
 '00000000-0000-4000-8000-000000009504','00000000-0000-4000-8000-000000009503','00000000-0000-4000-8000-000000009503','consumable','good',10);
insert into public.reservations(id,show_id,requested_by,responsible_id,start_date,end_date,status,approved_at,approved_by)
values ('00000000-0000-4000-8000-000000009506','00000000-0000-4000-8000-000000009503',
 '00000000-0000-4000-8000-000000009501','00000000-0000-4000-8000-000000009501',
 now()-interval '10 minutes',now()+interval '1 day','approved',now(),'00000000-0000-4000-8000-000000009501');
insert into public.reservation_items(reservation_id,asset_id,quantity)
values ('00000000-0000-4000-8000-000000009506','00000000-0000-4000-8000-000000009505',4);
insert into stage_operations.import_batches(source_sha256,created_by)
values(repeat('9',64),'00000000-0000-4000-8000-000000009501');
insert into stage_operations.import_items(source_sha256,source_row,inventory_number,payload)
values(repeat('9',64),'Test:1','BROWSE-XL','{"name":"Excel item"}') returning id as imported_id \gset
select set_config('test.catalog_import_key','i:'||:'imported_id',true);

set local role authenticated;
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000009501';
do $$
declare a uuid:='00000000-0000-4000-8000-000000009505'; k text:='a:'||a::text; i text:=current_setting('test.catalog_import_key');
begin
  if not exists(select 1 from public.stage_catalog_stock_now(array[a]) where state='limited' and free_quantity=6) then
    raise exception 'Approved reservation did not reduce the physical balance';
  end if;
  perform public.stage_set_catalog_favorite(k,true);
  perform public.stage_set_catalog_favorite(k,true);
  perform public.stage_set_catalog_favorite(i,true);
  if public.stage_catalog_favorites()<>array[k,i] then raise exception 'Favorites were not stored uniquely'; end if;
end $$;
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000009502';
do $$
declare a uuid:='00000000-0000-4000-8000-000000009505';
begin
  if exists(select 1 from public.stage_catalog_stock_now(array[a])) or cardinality(public.stage_catalog_favorites())<>0 then
    raise exception 'Restricted catalogue exposed another employee data';
  end if;
  begin
    perform public.stage_set_catalog_favorite('a:'||a::text,true);
    raise exception 'A hidden asset could be favorited';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
insert into public.user_show_access(user_id,show_id,granted_by)
values('00000000-0000-4000-8000-000000009502','00000000-0000-4000-8000-000000009503','00000000-0000-4000-8000-000000009501');
insert into public.user_warehouse_access(user_id,warehouse_id,granted_by)
values('00000000-0000-4000-8000-000000009502','00000000-0000-4000-8000-000000009504','00000000-0000-4000-8000-000000009501');
update public.assets set location_type='project',physical_show_id='00000000-0000-4000-8000-000000009507'
where id='00000000-0000-4000-8000-000000009505';
set local role authenticated;
do $$ begin
  if not exists(select 1 from public.stage_catalog_stock_now(array['00000000-0000-4000-8000-000000009505'::uuid])
    where state='unavailable' and free_quantity=0 and visible_physical_show_id is null) then
    raise exception 'Scoped reader lost the asset or saw an inaccessible show'; end if;
end $$;
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000009501';
do $$ begin
  if not exists(select 1 from public.stage_catalog_stock_now(array['00000000-0000-4000-8000-000000009505'::uuid])
    where visible_physical_show_id='00000000-0000-4000-8000-000000009507') then
    raise exception 'Authorized reader did not see the physical location'; end if;
end $$;
reset role;
update public.profiles set is_active=false where id='00000000-0000-4000-8000-000000009501';
set local role authenticated;
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000009501';
do $$ begin
  if cardinality(public.stage_catalog_favorites())<>0 then
    raise exception 'Expired authorization retained favorites';
  end if;
end $$;
rollback;
