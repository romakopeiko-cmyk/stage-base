begin;

insert into auth.users(id,email,email_confirmed_at) values
 ('00000000-0000-4000-8000-000000009451','show-editor@example.invalid',now()),
 ('00000000-0000-4000-8000-000000009452','show-viewer@example.invalid',now()),
 ('00000000-0000-4000-8000-000000009453','show-restricted@example.invalid',now());
insert into public.roles(code,name) values ('creative_producer','Test producer'),('employee','Test worker') on conflict(code) do nothing;
insert into public.profiles(id,full_name,role_id,is_active,is_admin)
select u.id,'Test team member',r.id,true,r.code='creative_producer'
from auth.users u cross join public.roles r
where (u.id='00000000-0000-4000-8000-000000009451' and r.code='creative_producer')
   or (u.id in ('00000000-0000-4000-8000-000000009452','00000000-0000-4000-8000-000000009453') and r.code='employee');
insert into public.permissions(code,name,module) select c,c,split_part(c,'.',1)
from unnest(array['shows.view','team.invite','team.permissions']) c on conflict(code) do nothing;
insert into public.role_permissions(role_id,permission_id)
select r.id,p.id from public.roles r cross join public.permissions p
where (r.code='creative_producer' and p.code in ('shows.view','shows.create','shows.edit','team.invite','team.permissions'))
   or (r.code='employee' and p.code='shows.view') on conflict do nothing;

set local role authenticated;
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000009451';
select public.stage_save_show(null,null,'Test show workspace',null,'planned',null,null,null,null) as show_id \gset
select set_config('stage.test_show',:'show_id',true),set_config('stage.test_path',
  :'show_id'||'/00000000-0000-4000-8000-000000009451/00000000-0000-4000-8000-000000009454',true);
select public.stage_v1_save_catalog_member('00000000-0000-4000-8000-000000009452',null,true,array['shows.view'],
  array[:'show_id'::uuid],array[]::uuid[]);
select public.stage_v1_save_catalog_member('00000000-0000-4000-8000-000000009453',null,true,array['shows.view'],
  array[]::uuid[],array[]::uuid[]);
select set_config('stage.test_phases','[
  {"phase":"preparation","starts_on":"2027-01-01","ends_on":"2027-01-20"},
  {"phase":"setup"},
  {"phase":"performances"},
  {"phase":"strike"}
]',true);

do $$
declare
  show_key uuid:=current_setting('stage.test_show')::uuid;
  path text:=current_setting('stage.test_path');
  phases jsonb:=current_setting('stage.test_phases')::jsonb;
  file_key uuid;
begin
  if public.stage_save_show_phases(show_key,0,phases)<>1 then raise exception 'Unexpected show revision'; end if;
  begin
    perform public.stage_save_show_phases(show_key,0,phases);
    raise exception 'Stale revision was accepted';
  exception when serialization_failure then null;
  end;
  insert into storage.objects(bucket_id,name) values ('stage-show-files',path);
  if exists (select 1 from storage.objects where bucket_id='stage-show-files' and name=path) then
    raise exception 'Unregistered file is readable';
  end if;
  file_key:=public.stage_register_show_file(show_key,path,'test.pdf','application/pdf',10);
  if file_key is null or file_key is distinct from public.stage_register_show_file(show_key,path,'test.pdf','application/pdf',10)
    then raise exception 'File registration failed or duplicated the record'; end if;
end $$;

set local request.jwt.claim.sub='00000000-0000-4000-8000-000000009452';
do $$
declare
  show_key uuid:=current_setting('stage.test_show')::uuid;
  path text:=current_setting('stage.test_path');
begin
  if (select count(*) from public.stage_show_phases where show_id=show_key)<>4
    or (select count(*) from public.stage_show_files where show_id=show_key)<>1
    or not exists (select 1 from storage.objects where bucket_id='stage-show-files' and name=path) then
    raise exception 'Scoped viewer cannot access the show schedule or files';
  end if;
  begin
    perform public.stage_save_show_phases(show_key,1,current_setting('stage.test_phases')::jsonb);
    raise exception 'Viewer edited the schedule';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into storage.objects(bucket_id,name) values('stage-show-files',
      show_key::text||'/00000000-0000-4000-8000-000000009452/00000000-0000-4000-8000-000000009455');
    raise exception 'Viewer uploaded an object';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.stage_register_show_file(show_key,path,'test.pdf','application/pdf',10);
    raise exception 'Viewer registered an object';
  exception when insufficient_privilege then null;
  end;
end $$;

set local request.jwt.claim.sub='00000000-0000-4000-8000-000000009453';
do $$
declare show_key uuid:=current_setting('stage.test_show')::uuid;
begin
  if exists(select 1 from public.stage_show_phases where show_id=show_key)
    or exists(select 1 from public.stage_show_files where show_id=show_key)
    or exists(select 1 from storage.objects where bucket_id='stage-show-files' and name=current_setting('stage.test_path')) then
    raise exception 'Show scope leaked schedule or files';
  end if;
end $$;
reset role;

do $$
begin
  if (select count(*) from public.audit_log where show_id=current_setting('stage.test_show')::uuid
      and action_type in ('show_schedule_updated','show_file_uploaded'))<>2 then
    raise exception 'Show audit row missing or duplicated';
  end if;
  if has_function_privilege('anon','public.stage_save_show_phases(uuid,integer,jsonb)','execute')
    or has_function_privilege('anon','public.stage_register_show_file(uuid,text,text,text,bigint)','execute') then
    raise exception 'Anonymous user can execute show operations';
  end if;
end $$;
rollback;
