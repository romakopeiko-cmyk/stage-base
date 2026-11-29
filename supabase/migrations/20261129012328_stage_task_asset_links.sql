begin;

create table public.stage_task_assets (
  task_id bigint not null references public.stage_tasks(id),
  asset_id uuid not null references public.assets(id),
  linked_by uuid not null default auth.uid() references public.profiles(id),
  created_at timestamptz not null default statement_timestamp(),
  primary key (task_id, asset_id)
);

create index stage_task_assets_asset_idx on public.stage_task_assets(asset_id);
alter table public.stage_task_assets enable row level security;
revoke all on public.stage_task_assets from public, anon, authenticated;
grant select on public.stage_task_assets to authenticated;
grant insert (task_id, asset_id) on public.stage_task_assets to authenticated;

create policy stage_task_assets_read on public.stage_task_assets for select to authenticated
using (
  exists (select 1 from public.stage_tasks t where t.id = stage_task_assets.task_id and (
    (t.owner_id=(select auth.uid()) and (t.show_id is null or public.has_show_access(t.show_id)))
    or (t.assigned_by=(select auth.uid()) and public.has_permission('team.manage') and public.has_show_access(t.show_id))
  ))
  and exists (select 1 from public.assets a where a.id = stage_task_assets.asset_id)
);

create policy stage_task_assets_insert on public.stage_task_assets for insert to authenticated
with check (
  linked_by = (select auth.uid())
  and exists (
    select 1 from public.stage_tasks t
    where t.id = stage_task_assets.task_id and t.owner_id = (select auth.uid())
      and t.inspection_id is null and t.status <> 'done'
      and (t.assigned_by is null or t.status = 'doing')
  )
  and exists (
    select 1 from public.assets a where a.id = stage_task_assets.asset_id and not a.is_archived
  )
);

create function stage_operations.task_asset_record_history()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  insert into public.stage_task_history(task_id, actor_id, changes)
  values (new.task_id, new.linked_by, jsonb_build_object('action', 'asset_linked'));
  return new;
end;
$$;

revoke execute on function stage_operations.task_asset_record_history() from public, anon, authenticated;
create trigger stage_task_asset_history after insert on public.stage_task_assets
  for each row execute function stage_operations.task_asset_record_history();

commit;
