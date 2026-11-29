begin;

create table stage_operations.team_history_identity (
  id uuid primary key,
  retired_at timestamptz
);
alter table stage_operations.team_history_identity enable row level security;
revoke all on stage_operations.team_history_identity from public,anon,authenticated;
insert into stage_operations.team_history_identity(id) select id from public.profiles;

create function stage_operations.register_team_history_identity()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  insert into stage_operations.team_history_identity(id) values(new.id);
  return new;
end $$;
create function stage_operations.retire_team_history_identity()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  update stage_operations.team_history_identity set retired_at=statement_timestamp() where id=old.id;
  return old;
end $$;
revoke execute on function stage_operations.register_team_history_identity(),
  stage_operations.retire_team_history_identity() from public,anon,authenticated;
create trigger stage_history_identity_register before insert on public.profiles
for each row execute function stage_operations.register_team_history_identity();
create trigger stage_history_identity_retire after delete on public.profiles
for each row execute function stage_operations.retire_team_history_identity();

-- Explicit history columns only. Current responsibilities continue to reference
-- the operational profile and block deletion until the workflow transfers them.
do $$
declare fk record;
begin
  for fk in
    select c.conname,n.nspname as namespace,t.relname,a.attname
    from pg_catalog.pg_constraint c
    join pg_catalog.pg_class t on t.oid=c.conrelid
    join pg_catalog.pg_namespace n on n.oid=t.relnamespace
    join pg_catalog.pg_attribute a on a.attrelid=t.oid and a.attnum=c.conkey[1]
    where c.contype='f' and c.confrelid='public.profiles'::regclass and cardinality(c.conkey)=1
      and c.confdeltype='a'
      and (n.nspname,t.relname,a.attname) in (
        ('public','audit_log','actor_id'),('public','stage_task_history','actor_id'),
        ('public','stage_task_comments','author_id'),('public','stage_task_assets','linked_by'),
        ('public','stage_tasks','owner_id'),('public','stage_tasks','assigned_by'),
        ('public','asset_documents','uploaded_by'),('public','asset_photos','uploaded_by'),
        ('public','asset_finances','updated_by'),('public','assets','created_by'),
        ('public','asset_writeoffs','initiated_by'),('public','asset_writeoffs','authorized_by'),
        ('public','asset_writeoffs','completed_by'),('public','inspections','inspected_by'),
        ('public','inspections','deadline_changed_by'),('public','inspections','emergency_release_by'),
        ('public','inventory_items','checked_by'),('public','inventory_sessions','created_by'),
        ('public','movements','approved_by'),('public','movements','received_by'),
        ('public','movements','handed_over_by'),('public','movements','created_by'),
        ('public','reimbursements','approved_by'),('public','reimbursements','created_by'),
        ('public','repair_costs','recorded_by'),('public','repairs','reported_by'),
        ('public','reservations','approved_by'),('public','stage_show_files','uploaded_by'),
        ('stage_operations','import_batches','created_by'),('stage_operations','import_catalog_revisions','actor_id'),
        ('stage_operations','import_items','resolved_by')
      )
    order by n.nspname,t.relname,c.conname
  loop
    execute format('alter table %I.%I drop constraint %I, add constraint %I foreign key (%I) references stage_operations.team_history_identity(id)',
      fk.namespace,fk.relname,fk.conname,fk.conname,fk.attname);
  end loop;
end $$;

alter function stage_operations.team_employee_dependencies(uuid) rename to team_remaining_profile_dependencies;

create function stage_operations.team_employee_dependencies(member uuid) returns jsonb
language sql stable security definer set search_path='' as $$
  select stage_operations.team_remaining_profile_dependencies(member)
    || coalesce((select jsonb_object_agg(name,total) from (
       select 'stage_tasks.owner_id' as name,count(*) as total from public.stage_tasks where owner_id=member and status<>'done'
       union all
       select 'stage_tasks.assigned_by',count(*) from public.stage_tasks where assigned_by=member and status<>'done'
    ) refs where total>0),'{}'::jsonb)
$$;
revoke execute on function stage_operations.team_employee_dependencies(uuid) from public,anon,authenticated;

-- Serialize new or reopened work against deletion of either participant.
create function stage_operations.guard_active_task_participants()
returns trigger language plpgsql security definer set search_path='' as $$
declare required_ids integer; found_ids integer;
begin
  if new.status='done' then return new; end if;
  select count(distinct participant) into required_ids
    from unnest(array[new.owner_id,new.assigned_by]) participant;
  select count(*) into found_ids from (
    select id from public.profiles where id in (new.owner_id,new.assigned_by)
    order by id for key share
  ) existing;
  if found_ids<>required_ids then
    raise exception 'Для активного завдання потрібні чинні профілі учасників.' using errcode='23503';
  end if;
  return new;
end $$;
revoke execute on function stage_operations.guard_active_task_participants() from public,anon,authenticated;
create trigger stage_guard_active_task_participants
before insert or update of owner_id,assigned_by,status on public.stage_tasks
for each row execute function stage_operations.guard_active_task_participants();

commit;
