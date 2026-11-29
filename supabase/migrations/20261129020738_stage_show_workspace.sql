begin;

create table public.stage_show_phases (
  show_id uuid not null references public.shows(id),
  phase text not null check (phase in ('preparation','setup','performances','strike')),
  starts_on date,
  ends_on date,
  primary key (show_id,phase),
  check ((starts_on is null and ends_on is null) or
    (starts_on is not null and ends_on is not null and isfinite(starts_on) and isfinite(ends_on) and starts_on<=ends_on))
);

create table public.stage_show_files (
  id uuid primary key default gen_random_uuid(),
  show_id uuid not null references public.shows(id),
  storage_path text not null unique,
  name text not null check(length(btrim(name)) between 1 and 255),
  mime_type text,
  bytes bigint check(bytes>=0 and bytes<=26214400),
  uploaded_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now()
);
create index stage_show_files_show_idx on public.stage_show_files(show_id,created_at desc);
alter table public.stage_show_phases enable row level security;
alter table public.stage_show_files enable row level security;
revoke all on public.stage_show_phases,public.stage_show_files from public,anon,authenticated;
grant select on public.stage_show_phases,public.stage_show_files to authenticated;

create function stage_operations.show_workspace_access(p_show uuid,p_edit boolean)
returns boolean language sql stable security invoker set search_path=''
as $$
  select (select auth.uid()) is not null and p_show is not null and public.has_permission('shows.view')
    and public.has_show_access(p_show) and (not p_edit or public.has_permission('shows.edit'))
$$;
revoke execute on function stage_operations.show_workspace_access(uuid,boolean) from public,anon,authenticated;
grant execute on function stage_operations.show_workspace_access(uuid,boolean) to authenticated;

create policy stage_show_phases_read on public.stage_show_phases for select to authenticated
  using(stage_operations.show_workspace_access(show_id,false));
create policy stage_show_files_read on public.stage_show_files for select to authenticated
  using(stage_operations.show_workspace_access(show_id,false));

insert into storage.buckets(id,name,public,file_size_limit)
values ('stage-show-files','stage-show-files',false,26214400);

create function stage_operations.show_file_path_access(p_path text,p_edit boolean)
returns boolean language plpgsql stable security invoker set search_path=''
as $$
declare show_key uuid;
begin
  if p_path is null or p_path !~ '^([0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/){2}[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
    then return false;
  end if;
  show_key:=split_part(p_path,'/',1)::uuid;
  if p_edit then
    return coalesce(stage_operations.show_workspace_access(show_key,true),false)
      and split_part(p_path,'/',2)=(select auth.uid())::text
      and exists(select 1 from public.shows where id=show_key);
  end if;
  return coalesce(stage_operations.show_workspace_access(show_key,false),false)
    and exists(select 1 from public.stage_show_files where show_id=show_key and storage_path=p_path);
end;
$$;
revoke execute on function stage_operations.show_file_path_access(text,boolean) from public,anon,authenticated;
grant execute on function stage_operations.show_file_path_access(text,boolean) to authenticated;
create policy stage_show_objects_insert on storage.objects for insert to authenticated
  with check(bucket_id='stage-show-files' and stage_operations.show_file_path_access(name,true));
create policy stage_show_objects_read on storage.objects for select to authenticated
  using(bucket_id='stage-show-files' and stage_operations.show_file_path_access(name,false));

create function stage_operations.save_show_phases(p_show uuid,p_revision integer,p_phases jsonb)
returns integer language plpgsql security definer set search_path=''
as $$
declare old_phases jsonb; new_phases jsonb; old_revision integer;
begin
  if not coalesce(stage_operations.show_workspace_access(p_show,true),false) then raise insufficient_privilege; end if;
  if jsonb_typeof(p_phases) is distinct from 'array' or octet_length(p_phases::text)>2500 then
    raise invalid_parameter_value;
  end if;
  if jsonb_array_length(p_phases)<>4 or exists(select 1 from jsonb_array_elements(p_phases) as e(value)
    where jsonb_typeof(e.value) is distinct from 'object') then raise invalid_parameter_value; end if;
  if (select count(distinct phase) from jsonb_to_recordset(p_phases) as e(phase text))<>4
    then raise invalid_parameter_value;
  end if;
  select revision into old_revision from public.shows where id=p_show for update;
  if not found or not coalesce(stage_operations.show_workspace_access(p_show,true),false) then raise insufficient_privilege; end if;
  if old_revision is distinct from p_revision then
    raise exception 'Шоу вже оновлено. Оновіть сторінку перед збереженням.' using errcode='40001';
  end if;

  select coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) into old_phases from public.stage_show_phases x where show_id=p_show;
  insert into public.stage_show_phases(show_id,phase,starts_on,ends_on)
  select p_show,e.phase,e.starts_on,e.ends_on from jsonb_to_recordset(p_phases) as e(phase text,starts_on date,ends_on date)
  on conflict(show_id,phase) do update set starts_on=excluded.starts_on,ends_on=excluded.ends_on;
  select coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) into new_phases from public.stage_show_phases x where show_id=p_show;
  update public.shows set revision=revision+1 where id=p_show;
  insert into public.audit_log(actor_id,action_type,entity_type,entity_id,show_id,description,old_values,new_values)
  values((select auth.uid()),'show_schedule_updated','show',p_show,p_show,'Оновлено графік шоу',old_phases,new_phases);
  return old_revision+1;
end;
$$;

create function stage_operations.register_show_file(p_show uuid,p_path text,p_name text,p_type text,p_bytes bigint)
returns uuid language plpgsql security definer set search_path=''
as $$
declare file_id uuid;
begin
  if not coalesce(stage_operations.show_file_path_access(p_path,true),false)
    or p_show is null or split_part(p_path,'/',1)<>p_show::text
    or not exists(select 1 from storage.objects where bucket_id='stage-show-files' and name=p_path)
    then raise insufficient_privilege;
  end if;
  if coalesce(length(btrim(p_name)),0) not between 1 and 255
    or length(coalesce(p_type,''))>160 or p_bytes is null or p_bytes not between 1 and 26214400
    then raise invalid_parameter_value;
  end if;
  select id into file_id from public.stage_show_files where storage_path=p_path;
  if found then return file_id; end if;
  insert into public.stage_show_files(show_id,storage_path,name,mime_type,bytes,uploaded_by)
  values(p_show,p_path,btrim(p_name),nullif(p_type,''),p_bytes,(select auth.uid()))
  on conflict(storage_path) do nothing returning id into file_id;
  if file_id is null then
    select id into file_id from public.stage_show_files where storage_path=p_path;
    return file_id;
  end if;
  insert into public.audit_log(actor_id,action_type,entity_type,entity_id,show_id,description)
  values((select auth.uid()),'show_file_uploaded','show_file',file_id,p_show,'Додано файл до шоу');
  return file_id;
end;
$$;

create function public.stage_save_show_phases(p_show uuid,p_revision integer,p_phases jsonb)
returns integer language sql security invoker set search_path=''
as $$ select stage_operations.save_show_phases(p_show,p_revision,p_phases) $$;
create function public.stage_register_show_file(p_show uuid,p_path text,p_name text,p_type text,p_bytes bigint)
returns uuid language sql security invoker set search_path=''
as $$ select stage_operations.register_show_file(p_show,p_path,p_name,p_type,p_bytes) $$;

revoke execute on function stage_operations.save_show_phases(uuid,integer,jsonb),stage_operations.register_show_file(uuid,text,text,text,bigint),
  public.stage_save_show_phases(uuid,integer,jsonb),public.stage_register_show_file(uuid,text,text,text,bigint) from public,anon,authenticated;
grant execute on function stage_operations.save_show_phases(uuid,integer,jsonb),stage_operations.register_show_file(uuid,text,text,text,bigint),
  public.stage_save_show_phases(uuid,integer,jsonb),public.stage_register_show_file(uuid,text,text,text,bigint) to authenticated;

commit;
