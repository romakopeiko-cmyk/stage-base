\set ON_ERROR_STOP on

\if :before
do $$
begin
  if to_regclass('stage_operations.asset_archive_requests') is not null
    or to_regprocedure('public.stage_v4_set_member_admin(uuid,boolean)') is null
    or to_regprocedure('stage_operations.catalog_import_current(bigint)') is null
    or (select count(*) from stage_operations.import_items) <> 1063
    or ((select count(*) from stage_operations.import_items where asset_id is null)
        + (select count(*) from public.assets where not is_archived)) < 1064 then
    raise exception 'Expected an unmodified Stage Base 2.2.12 snapshot with the Production catalog';
  end if;
end $$;
\else
do $$
begin
  if not exists(select 1 from pg_class where oid='stage_operations.asset_archive_requests'::regclass and relrowsecurity)
    or has_table_privilege('authenticated','stage_operations.asset_archive_requests','select')
    or has_function_privilege('anon','public.stage_get_asset_archive(uuid,text)','execute')
    or has_function_privilege('anon','public.stage_decide_asset_archive(uuid,boolean,text)','execute')
    or has_function_privilege('authenticated','public.stage_claim_asset_archive_mail()','execute')
    or has_function_privilege('authenticated','public.stage_finish_asset_archive_mail(uuid,uuid,boolean)','execute')
    or not has_function_privilege('service_role','public.stage_claim_asset_archive_mail()','execute')
    or not exists(select 1 from pg_trigger where tgrelid='public.stage_tasks'::regclass
      and tgname='stage_task_history' and tgenabled='O')
    or not exists(select 1 from pg_trigger where tgrelid='public.stage_tasks'::regclass
      and tgname='stage_task_timestamps' and tgenabled='O') then
    raise exception 'Unexpected candidate security grants, RLS or task history triggers';
  end if;
end $$;
\endif

-- Compare entire existing rows. Output the digests only to the calling script.
-- The three new stage_tasks columns and seven new permission definitions are
-- expected schema additions and have their own behavioral tests.
select k,count(*), md5(string_agg(v,E'\n' order by v))
from (
  select 'imports' as k,to_jsonb(t)::text as v from stage_operations.import_items t
  union all select 'assets',to_jsonb(t)::text from public.assets t
  union all select 'auth_users',to_jsonb(t)::text from auth.users t
  union all select 'auth_identities',to_jsonb(t)::text from auth.identities t
  union all select 'profiles',to_jsonb(t)::text from public.profiles t
  union all select 'roles',to_jsonb(t)::text from public.roles t
  union all select 'individual_rights',to_jsonb(t)::text from public.user_permissions t
  union all select 'role_rights',to_jsonb(t)::text from public.role_permissions t join public.permissions p on p.id=t.permission_id
    where p.code not in ('tasks.read','tasks.create','tasks.edit','tasks.assign','tasks.status','tasks.delete','tasks.assign_on_behalf')
  union all select 'permission_definitions',to_jsonb(t)::text from public.permissions t
    where t.code not in ('tasks.read','tasks.create','tasks.edit','tasks.assign','tasks.status','tasks.delete','tasks.assign_on_behalf')
  union all select 'show_access',to_jsonb(t)::text from public.user_show_access t
  union all select 'warehouse_access',to_jsonb(t)::text from public.user_warehouse_access t
  union all select 'tasks',(to_jsonb(t)-array['created_by','archived_at','archived_by'])::text from public.stage_tasks t
  union all select 'task_history',to_jsonb(t)::text from public.stage_task_history t
  union all select 'steps',to_jsonb(t)::text from public.stage_task_steps t
  union all select 'comments',to_jsonb(t)::text from public.stage_task_comments t
  union all select 'task_assets',to_jsonb(t)::text from public.stage_task_assets t
  union all select 'audit',to_jsonb(t)::text from public.audit_log t
  union all select 'buckets',to_jsonb(t)::text from storage.buckets t
  union all select 'objects',to_jsonb(t)::text from storage.objects t
) records
group by k order by k;
