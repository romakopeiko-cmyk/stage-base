begin;
insert into auth.users(id,email) values
 ('00000000-0000-4000-8000-000000005001','clerk@example.invalid'),
 ('00000000-0000-4000-8000-000000005002','receiver@example.invalid'),
 ('00000000-0000-4000-8000-000000005003','other@example.invalid');
insert into public.roles(code,name) values ('warehouse_manager','Test clerk'),('employee','Test worker') on conflict(code) do nothing;
insert into public.profiles(id,full_name,role_id,is_active)
select u.id,'Test user',r.id,true from auth.users u cross join public.roles r
where (u.id='00000000-0000-4000-8000-000000005001' and r.code='warehouse_manager')
   or (u.id in ('00000000-0000-4000-8000-000000005002','00000000-0000-4000-8000-000000005003') and r.code='employee');
insert into public.permissions(code,name,module) select c,c,'stock'
from unnest(array['movements.issue','movements.return','movements.transfer','assets.view','inspections.perform']) c
on conflict(code) do nothing;
insert into public.role_permissions(role_id,permission_id)
select r.id,p.id from public.roles r cross join public.permissions p where r.code='warehouse_manager'
and p.code in ('movements.issue','movements.return','movements.transfer','assets.view','inspections.perform')
on conflict do nothing;
insert into public.warehouses(id,name) values
 ('00000000-0000-4000-8000-000000005011','Test warehouse A'),
 ('00000000-0000-4000-8000-000000005012','Test warehouse B');
insert into public.shows(id,name) values ('00000000-0000-4000-8000-000000005013','Test show');
insert into public.assets(id,name,inventory_number,qr_code,warehouse_id,show_id,original_show_id,condition,tracking_type,quantity,created_by)
values
 ('00000000-0000-4000-8000-000000005021','Verified','STOCK-21','STOCK-QR21','00000000-0000-4000-8000-000000005011','00000000-0000-4000-8000-000000005013','00000000-0000-4000-8000-000000005013','good','individual',1,'00000000-0000-4000-8000-000000005001'),
 ('00000000-0000-4000-8000-000000005022','Consumable','STOCK-22','STOCK-QR22','00000000-0000-4000-8000-000000005011','00000000-0000-4000-8000-000000005013','00000000-0000-4000-8000-000000005013','good','consumable',10,'00000000-0000-4000-8000-000000005001'),
 ('00000000-0000-4000-8000-000000005023','Unverified','STOCK-23','STOCK-QR23','00000000-0000-4000-8000-000000005011','00000000-0000-4000-8000-000000005013','00000000-0000-4000-8000-000000005013','unverified','individual',1,'00000000-0000-4000-8000-000000005001');
insert into public.reservations(id,show_id,requested_by,responsible_id,start_date,end_date,status,approved_by,approved_at)
select id,'00000000-0000-4000-8000-000000005013','00000000-0000-4000-8000-000000005002',
 '00000000-0000-4000-8000-000000005002',now(),now()+interval '1 day','approved',
 '00000000-0000-4000-8000-000000005001',now()
from (values('00000000-0000-4000-8000-000000005025'::uuid),('00000000-0000-4000-8000-000000005026'::uuid)) v(id);
insert into public.reservation_items(reservation_id,asset_id,quantity) values
 ('00000000-0000-4000-8000-000000005025','00000000-0000-4000-8000-000000005021',1),
 ('00000000-0000-4000-8000-000000005025','00000000-0000-4000-8000-000000005022',5),
 ('00000000-0000-4000-8000-000000005026','00000000-0000-4000-8000-000000005023',1);

set local role authenticated;
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000005002';
do $$ begin
  perform public.stage_stock_issue('00000000-0000-4000-8000-000000005025','{}');
  raise exception 'Non-clerk could issue stock';
exception when insufficient_privilege then null;
end $$;
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000005001';
do $$
declare issue uuid; receipt jsonb; fixture jsonb='{"00000000-0000-4000-8000-000000005021":"STOCK-QR21","00000000-0000-4000-8000-000000005022":"STOCK-QR22"}';
  item uuid; consumable uuid;
begin
  begin
    perform public.stage_stock_issue('00000000-0000-4000-8000-000000005026','{"00000000-0000-4000-8000-000000005023":"STOCK-QR23"}');
    raise exception 'Issuing an unverified asset succeeded';
  exception when others then
    if sqlerrm not like '%Видача заблокована%' then raise; end if;
  end;
  issue:=public.stage_stock_issue('00000000-0000-4000-8000-000000005025',fixture);
  if issue is null or public.stage_stock_issue('00000000-0000-4000-8000-000000005025',fixture) is distinct from issue
    then raise exception 'Issuance is not idempotent'; end if;
  receipt:=public.stage_list_stock()->'outstanding';
  select (j->>'item_id')::uuid into item from jsonb_array_elements(receipt) j where j->>'inventory_number'='STOCK-21';
  select (j->>'item_id')::uuid into consumable from jsonb_array_elements(receipt) j where j->>'inventory_number'='STOCK-22';
  if item is null or consumable is null then raise exception 'Issued items unavailable to clerk'; end if;
  perform public.stage_stock_return(item,'00000000-0000-4000-8000-000000005011',1,0,'00000000-0000-4000-8000-000000005031');
  perform public.stage_stock_return(consumable,'00000000-0000-4000-8000-000000005011',1.5,2,'00000000-0000-4000-8000-000000005032');
  perform public.stage_stock_return(consumable,'00000000-0000-4000-8000-000000005011',1.5,2,'00000000-0000-4000-8000-000000005032');
  perform public.stage_stock_return(consumable,'00000000-0000-4000-8000-000000005011',0,1.5,'00000000-0000-4000-8000-000000005033');
  perform public.stage_stock_transfer('00000000-0000-4000-8000-000000005021','00000000-0000-4000-8000-000000005012','STOCK-QR21','00000000-0000-4000-8000-000000005034');
  perform set_config('app.test_stock_issue',issue::text,true);
end $$;
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000005003';
do $$ begin
  perform public.stage_stock_confirm(current_setting('app.test_stock_issue')::uuid);
  raise exception 'Foreign recipient could confirm receipt';
exception when insufficient_privilege then null;
end $$;
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000005002';
select public.stage_stock_confirm(current_setting('app.test_stock_issue')::uuid);
select public.stage_stock_confirm(current_setting('app.test_stock_issue')::uuid);
reset role;
do $$ begin
  if (select quantity from public.assets where inventory_number='STOCK-22')<>6.5
    or not exists(select 1 from public.assets where inventory_number='STOCK-21' and condition='unverified'
      and warehouse_id='00000000-0000-4000-8000-000000005012' and physical_show_id is null)
    or (select count(*) from public.stage_tasks where inspection_id is not null)<>2
    or (select count(*) from public.audit_log where action_type='receipt_confirmed')<>1
    then raise exception 'Stock, inspections or audit mismatch'; end if;
end $$;
rollback;
