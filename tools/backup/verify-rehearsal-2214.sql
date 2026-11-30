\set ON_ERROR_STOP on

-- Only definitions change in this release. Compare all task fields and
-- all permission assignments, including the fields introduced by 2.2.13.
select k,count(*),md5(string_agg(v,chr(10) order by v))
from (
  select 'full_tasks' as k,to_jsonb(t)::text as v from public.stage_tasks t
  union all select 'full_permissions',to_jsonb(t)::text from public.permissions t
  union all select 'full_role_permissions',to_jsonb(t)::text from public.role_permissions t
  union all select 'archive_requests',to_jsonb(t)::text from stage_operations.asset_archive_requests t
  union all select 'notifications',to_jsonb(t)::text from public.notifications t
) rows
group by k order by k;

\if :candidate_applied
do $$
begin
  if not exists(select 1 from pg_constraint
      where conrelid='public.stage_tasks'::regclass and conname='stage_task_show_requires_issuer' and convalidated)
    or not exists(select 1 from pg_trigger
      where tgrelid='public.stage_tasks'::regclass and tgname='stage_task_keep_author' and tgenabled='O')
    or has_function_privilege('anon','public.stage_task_party_options(uuid)','execute')
    or has_function_privilege('anon','public.stage_assign_task_with_issuer(uuid,uuid,uuid,text,text,text,timestamptz,timestamptz)','execute') then
    raise exception 'Unexpected candidate constraint, creator guard or RPC privileges';
  end if;
end $$;
\else
do $$
begin
  if (select count(*) from supabase_migrations.schema_migrations
        where name in ('stage_task_controls_2213','stage_asset_archive_requests_2213','stage_task_participants_2213')
          or version in ('20261129214742','20261129214743','20261129215500')) <> 3
    or (select count(*) from stage_operations.import_items) <> 1063
    or not exists(select 1 from pg_constraint
       where conrelid='public.stage_tasks'::regclass and conname='stage_task_assignment_scope' and convalidated)
    or exists(select 1 from public.stage_tasks where show_id is not null and assigned_by is null)
  then raise exception 'Expected an unmodified Production 2.2.13 schema and its catalog'; end if;
end $$;
\endif
