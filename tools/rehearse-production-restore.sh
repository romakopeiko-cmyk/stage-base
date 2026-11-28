#!/usr/bin/env bash
set -euo pipefail
umask 077

container=${STAGE_RESTORE_CONTAINER:-stage-restore-test}
expected=${STAGE_EXPECTED_IMPORT_COUNT:-1063}
restore_role=${STAGE_RESTORE_DB_ROLE:-supabase_admin}
source=${1:-}
if [[ $# != 1 || "$source" != '-' && ! -r "$source" || ! "$expected" =~ ^[0-9]+$ ]]; then
  printf 'Usage: %s decrypted-pg_dump-file (or - to read decrypted bytes from stdin)\n' "$0" >&2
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
db=stage_restore_223_$(date -u +%s)_$RANDOM
trap '"${runner[@]}" rm -rf -- "$scratch"' EXIT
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
