#!/usr/bin/env bash
set -euo pipefail
umask 077

container=${STAGE_RESTORE_CONTAINER:-stage-restore-test}
expected=${STAGE_EXPECTED_IMPORT_COUNT:-1063}
restore_role=${STAGE_RESTORE_DB_ROLE:-supabase_admin}
candidate=${STAGE_REHEARSE_RELEASE:-}
source=${1:-}
if [[ $# != 1 || "$source" != '-' && ! -r "$source" || ! "$expected" =~ ^[0-9]+$ ]]; then
  printf 'Usage: %s decrypted-pg_dump-file (or - to read decrypted bytes from stdin)\n' "$0" >&2
  exit 2
fi
if [[ -n "$candidate" && "$candidate" != 2.2.7 && "$candidate" != 2.2.13 && "$candidate" != 2.2.14 ]]; then
  printf 'Supported candidates: STAGE_REHEARSE_RELEASE=2.2.7, 2.2.13 or 2.2.14\n' >&2
  exit 2
fi
if [[ -n "$candidate" && "${STAGE_REHEARSE_CANDIDATE:-0}" == 1 ]]; then
  printf 'Select one candidate rehearsal.\n' >&2
  exit 2
fi
if [[ "$(docker inspect --type container --format '{{.State.Running}}:{{.HostConfig.NetworkMode}}' "$container")" != 'true:none' ]]; then
  printf 'Expected a running restore container with Docker network mode none.\n' >&2
  exit 2
fi

if [[ "$restore_role" != supabase_admin && "$restore_role" != postgres ]]; then
  printf 'Expected a local Supabase restore role: supabase_admin or postgres.\n' >&2
  exit 2
fi

runner=(docker exec -u postgres -i "$container")
psql=("${runner[@]}" psql -X -h /var/run/postgresql -U postgres -v ON_ERROR_STOP=1)
if [[ "$("${psql[@]}" -d postgres -Atqc "select inet_server_addr() is null and current_setting('server_version_num')::int/10000=17" </dev/null)" != t ]]; then
  printf 'Expected a local PostgreSQL 17 Unix socket.\n' >&2
  exit 2
fi

scratch=$("${runner[@]}" mktemp -d /tmp/stage-restore.XXXXXXXX </dev/null)
db=stage_restore_$(date -u +%s)_$RANDOM
cleanup() {
  if [[ "$candidate" == 2.2.13 || "$candidate" == 2.2.14 ]]; then
    "${runner[@]}" dropdb -h /var/run/postgresql -U postgres --if-exists "$db" </dev/null
  fi
  "${runner[@]}" rm -rf -- "$scratch"
}
trap cleanup EXIT
copy_archive() {
  "${runner[@]}" sh -c 'umask 077; cat > "$1/dump"' sh "$scratch"
}
if [[ "$source" == '-' ]]; then
  copy_archive
else
  copy_archive < "$source"
fi
if ! "${runner[@]}" sh -c 'pg_restore --list "$1/dump" > "$1/all.list" 2>"$1/list.err"' sh "$scratch"; then
  printf 'Expected a decrypted pg_dump custom or tar archive. The source file was left intact.\n' >&2
  exit 2
fi

# Omit event trigger TOC entries and their attached comments/ACLs only. Keep
# ordinary table triggers, functions, actual owners, RLS and all row data.
"${runner[@]}" sh -c '
  awk '"'"'! /^[[:digit:]]+; [[:digit:]]+ [[:digit:]]+ (EVENT TRIGGER |(COMMENT|ACL|SECURITY LABEL) - EVENT TRIGGER )/'"'"' \
    "$1/all.list" > "$1/restore.list"
  awk '"'"'/^[[:digit:]]+; [[:digit:]]+ [[:digit:]]+ EVENT TRIGGER /{n++} END{print "Event triggers excluded from this rehearsal: " n+0}'"'"' "$1/all.list"
' sh "$scratch"
"${runner[@]}" createdb -h /var/run/postgresql -U postgres -T template0 "$db"
printf 'Disposable database: %s\n' "$db"
"${runner[@]}" pg_restore -h /var/run/postgresql -U "$restore_role" -d "$db" \
  --exit-on-error --single-transaction --use-list "$scratch/restore.list" "$scratch/dump"

"${psql[@]}" -d "$db" -Atq -v expected="$expected" <<'SQL'
select set_config('stage.expected_import_count', :'expected', false) as expected \gset
do $$
begin
  if (select count(*) from stage_operations.import_items) <> current_setting('stage.expected_import_count')::bigint then
    raise exception 'Unexpected number of source import records';
  end if;
  if exists (select 1 from stage_operations.import_items i left join public.assets a on a.id=i.asset_id
      where i.asset_id is not null and a.id is null) then
    raise exception 'Import linkage integrity check failed';
  end if;
  if exists(select 1 from public.profiles p left join auth.users u on u.id=p.id where u.id is null) then
    raise exception 'Auth/profile integrity check failed';
  end if;
  if exists(select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace
      where n.nspname='public' and c.relkind in ('r','p') and not c.relrowsecurity) then
    raise exception 'Expected RLS on all public application tables';
  end if;
end;
$$;
select 'import_items='||count(*) from stage_operations.import_items;
select 'assets='||count(*) from public.assets;
select 'profiles='||count(*) from public.profiles;
select 'public_policies='||count(*) from pg_policies where schemaname='public';
SQL
printf 'PASS: database recovery rehearsal. Managed event triggers and Storage object bytes require separate verification.\n'
if [[ "$candidate" == 2.2.7 ]]; then
  root=$(cd -- "$(dirname -- "$0")/.." && pwd)
  counts() {
    "${psql[@]}" -d "$db" -Atq <<'SQL'
select jsonb_build_object('imports',(select count(*) from stage_operations.import_items),
  'assets',(select count(*) from public.assets),'auth',(select count(*) from auth.users),
  'profiles',(select count(*) from public.profiles),'tasks',(select count(*) from public.stage_tasks),
  'grants',(select count(*) from public.user_permissions),'shows',(select count(*) from public.shows),
  'warehouses',(select count(*) from public.warehouses),'audit',(select count(*) from public.audit_log),
  'files',(select count(*) from storage.objects));
SQL
  }
  "${psql[@]}" -d "$db" -q <<'SQL'
do $$ begin
  if to_regprocedure('stage_operations.catalog_import_current(bigint)') is null
    or to_regprocedure('public.stage_v1_save_catalog_member(uuid,text,boolean,text[],uuid[],uuid[])') is null
    or to_regclass('public.stage_task_steps') is null
    or to_regclass('stage_operations.stock_custody') is not null then
    raise exception 'Expected a Production 2.2.6 snapshot before any PR #41 migrations'; end if;
end $$;
SQL
  before=$(counts)
  for migration in \
    20261126021246_stock_custody.sql \
    20261127110000_inventory_warehouse_workflow.sql \
    20261127113000_repair_intake_workflow.sql \
    20261127120000_repair_verified_completion.sql \
    20261128204121_catalog_ai_quota.sql \
    20261128212032_production_team_task_review.sql \
    20261129012328_stage_task_asset_links.sql \
    20261129013750_stage_location_management.sql \
    20261129020424_stage_catalog_browse.sql \
    20261129020738_stage_show_workspace.sql
  do
    "${psql[@]}" -d "$db" -q < "$root/supabase/migrations/$migration"
    printf 'Applied to rehearsal database: %s\n' "$migration"
  done
  [[ "$before" == "$(counts)" ]] || { echo 'Candidate changed existing record counts.' >&2; exit 1; }
  "${psql[@]}" -d "$db" -q <<'SQL'
do $$ begin
  if exists(select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace
      where n.nspname='public' and c.relkind in ('r','p') and not c.relrowsecurity)
    or has_function_privilege('anon','public.stage_catalog_stock_now(uuid[])','execute')
    or has_column_privilege('authenticated','public.assets','physical_show_id','select')
    or has_function_privilege('anon','public.stage_save_show_phases(uuid,integer,jsonb)','execute')
    or has_function_privilege('anon','public.stage_register_show_file(uuid,text,text,text,bigint)','execute')
    or not exists(select 1 from storage.buckets where id='stage-show-files' and not public) then
    raise exception 'Unexpected candidate row security, RPC grants or Storage configuration'; end if;
end $$;
SQL
  printf '%s\n' "$before"
  printf 'PASS: Stage Base 2.2.7 rehearsed against the recovered database.\n'
fi
if [[ "$candidate" == 2.2.13 ]]; then
  root=$(cd -- "$(dirname -- "$0")/.." && pwd)
  run_sql() { "${psql[@]}" -d "$db" "$@"; }
  candidate_checks="$root/tools/backup/verify-rehearsal-2213.sql"
  signature() {
    run_sql -Atq -v "before=$1" < "$candidate_checks"
  }
  before=$(signature true)
  if [[ -n ${STAGE_RESTORE_EXPECTED_SIGNATURE_FILE:-} &&
    "$before" != "$(cat -- "$STAGE_RESTORE_EXPECTED_SIGNATURE_FILE")" ]]; then
    echo 'Restored records differ from the Production snapshot.' >&2
    exit 1
  fi
  for migration in \
    20261129214742_stage_task_controls_2213.sql \
    20261129214743_stage_asset_archive_requests_2213.sql \
    20261129215500_stage_task_participants_2213.sql
  do
    run_sql -q < "$root/supabase/migrations/$migration"
    printf 'Applied to rehearsal database: %s\n' "$migration"
  done
  [[ "$before" == "$(signature false)" ]] || { echo 'Existing records differ after the rehearsal.' >&2; exit 1; }
  run_sql -q < "$root/tools/test-workstation-2213.sql" > /dev/null
  printf 'PASS: Stage Base 2.2.13 restored database, migrations, row parity and access checks.\n'
fi
if [[ "$candidate" == 2.2.14 ]]; then
  root=$(cd -- "$(dirname -- "$0")/.." && pwd)
  run_sql() { "${psql[@]}" -d "$db" "$@"; }
  snapshot() {
    cat "$root/tools/backup/verify-rehearsal-2213.sql" "$root/tools/backup/verify-rehearsal-2214.sql" |
      run_sql -Atq -v before=false -v "candidate_applied=$1"
  }
  before=$(snapshot false)
  if [[ -n ${STAGE_RESTORE_EXPECTED_SIGNATURE_FILE:-} &&
    "$before" != "$(cat -- "$STAGE_RESTORE_EXPECTED_SIGNATURE_FILE")" ]]; then
    echo 'Restored records differ from the Production snapshot.' >&2
    exit 1
  fi
  run_sql -q < "$root/supabase/migrations/20261130010843_stage_task_participant_creation_2214.sql"
  [[ "$before" == "$(snapshot true)" ]] || { echo 'Existing records differ after the rehearsal.' >&2; exit 1; }
  run_sql -q < "$root/tools/test-task-creation-2214.sql" > /dev/null
  printf 'PASS: Stage Base 2.2.14 restored database, migration, row parity and access checks.\n'
fi
if [[ "${STAGE_REHEARSE_CANDIDATE:-0}" == 1 ]]; then
  root=$(cd -- "$(dirname -- "$0")/.." && pwd)
  for migration in \
    20261127130000_imported_catalog_visibility.sql \
    20261128100000_canonical_catalog_team.sql \
    20261128101000_canonical_catalog_member_management.sql
  do
    "${psql[@]}" -d "$db" -q < "$root/supabase/migrations/$migration"
    printf 'Applied to rehearsal database: %s\n' "$migration"
  done
  "${psql[@]}" -d "$db" -Atq -v expected="$expected" <<'SQL'
select set_config('stage.expected_import_count', :'expected', false) as expected \gset
do $$
begin
  if (select count(*) from stage_operations.import_items) <> current_setting('stage.expected_import_count')::bigint then
    raise exception 'Candidate changed the source import count';
  end if;
  if has_function_privilege('anon','public.stage_import_catalog_page(bigint)','EXECUTE')
    or not has_function_privilege('authenticated','public.stage_import_catalog_page(bigint)','EXECUTE')
    or has_function_privilege('anon','public.stage_v1_set_catalog_admin(uuid,boolean)','EXECUTE') then
    raise exception 'Unexpected candidate RPC privileges';
  end if;
end;
$$;
SQL
  printf 'PASS: PR #33 rehearsed against the recovered database.\n'
fi
