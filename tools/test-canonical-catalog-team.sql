begin;
insert into auth.users(id,email,email_confirmed_at) values
 ('00000000-0000-4000-8000-000000003001','producer@example.invalid',now()),
 ('00000000-0000-4000-8000-000000003002','worker@example.invalid',now());
insert into public.roles(code,name) values ('creative_producer','Producer'),('employee','Employee');
insert into public.profiles(id,full_name,role_id,is_admin,is_active)
select '00000000-0000-4000-8000-000000003001','Producer',id,true,true from public.roles where code='creative_producer';
insert into public.permissions(code,name,module)
select code,code,'fixture' from unnest(array['assets.view','assets.create','assets.edit','assets.photos','team.invite','team.permissions']) code;
insert into public.role_permissions(role_id,permission_id)
select r.id,p.id from public.roles r cross join public.permissions p where r.code='creative_producer';
insert into public.shows(id,name) values ('00000000-0000-4000-8000-000000003003','Accessible show');
insert into public.warehouses(id,name) values ('00000000-0000-4000-8000-000000003004','Accessible warehouse');
set local role authenticated;
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000003001';
select public.stage_v1_prepare_invitation('worker@example.invalid','Worker',null,'Реквізитор',
 array['assets.view','assets.create','assets.edit','assets.photos'],
 array['00000000-0000-4000-8000-000000003003'::uuid],array['00000000-0000-4000-8000-000000003004'::uuid]);
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000003002';
do $$ begin
  if not public.stage_v1_claim_invitation() then raise exception 'Claim failed'; end if;
  if not public.has_permission('assets.photos')
     or not public.has_permission('assets.create') or not public.has_permission('assets.edit')
     or public.has_permission('team.permissions') then raise exception 'Incorrect delegated rights'; end if;
end $$;
insert into public.assets(name,inventory_number,show_id,original_show_id,warehouse_id)
values('Synthetic asset','CAT-FIXTURE','00000000-0000-4000-8000-000000003003',
 '00000000-0000-4000-8000-000000003003','00000000-0000-4000-8000-000000003004');
update public.assets set name='Updated synthetic asset' where inventory_number='CAT-FIXTURE';
do $$ begin
  if not exists(select id from public.assets where inventory_number='CAT-FIXTURE' and name='Updated synthetic asset') then
    raise exception 'Delegated edit failed'; end if;
end $$;
insert into storage.objects(bucket_id,name)
select 'asset-photos',id::text||'/fixture-photo' from public.assets where inventory_number='CAT-FIXTURE';
insert into public.asset_photos(asset_id,storage_path)
select id,id::text||'/fixture-photo' from public.assets where inventory_number='CAT-FIXTURE';
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000003001';
select public.stage_v1_set_catalog_admin('00000000-0000-4000-8000-000000003002',true);
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000003002';
do $$ begin
  perform public.stage_v1_invitation_options();
  begin
    perform public.stage_v1_set_catalog_admin('00000000-0000-4000-8000-000000003001',false);
    raise exception 'Delegated administrator changed protected leadership';
  exception when insufficient_privilege then null; end;
end $$;
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000003001';
select public.stage_v1_set_catalog_admin('00000000-0000-4000-8000-000000003002',false);
select public.stage_v1_save_catalog_member('00000000-0000-4000-8000-000000003002','Комірник',false,
 array['assets.view'],'{}','{}');
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000003002';
do $$ begin
   if public.has_permission('assets.view') or exists(select id from public.assets where inventory_number='CAT-FIXTURE') then
     raise exception 'Deactivated user retained access'; end if;
end $$;
reset role;
do $$ begin
  if not exists(select 1 from public.audit_log where action_type='team_access_changed') or (select count(*) from public.audit_log where action_type='team_admin_changed')<>2 then raise exception 'Missing audit'; end if;
end $$;
rollback;
