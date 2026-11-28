#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(git rev-parse --show-toplevel)"
repo=$PWD
[[ -n ${CODESPACE_NAME:-} && -n ${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN:-} ]] || { echo 'Run in your existing private Codespace.' >&2; exit 2; }
for cmd in docker node gh gpg git tar curl; do command -v "$cmd" >/dev/null; done
gh auth status >/dev/null 2>&1 || gh auth login -h github.com -w
docker info >/dev/null 2>&1
container=${STAGE_RESTORE_CONTAINER:-stage-restore-test}
[[ $(docker inspect --format '{{.State.Running}}:{{.HostConfig.NetworkMode}}' "$container") == 'true:none' ]]
db=${STAGE_RECOVERED_DB:-$(docker exec -u postgres "$container" psql -XAtq -h /var/run/postgresql -U postgres -d postgres -c "select datname from pg_database where datname ~ '^stage_restore_223_[0-9]+_[0-9]+$' order by datname desc limit 1")}
[[ "$db" =~ ^stage_restore_223_[0-9]+_[0-9]+$ ]] || { echo 'Set STAGE_RECOVERED_DB to the successful rehearsal database name.' >&2; exit 2; }
source_db=(docker exec -u postgres "$container" psql -XAtq -v ON_ERROR_STOP=1 -h /var/run/postgresql -U postgres -d "$db")
count=$("${source_db[@]}" -c "select count(*) from storage.objects where bucket_id in ('asset-photos','asset-documents')")
[[ "$count" == 1 ]] || { echo 'Storage inventory differs from the single-file snapshot; stop and reconcile it.' >&2; exit 2; }
read -r -p 'Path of the original private photo downloaded from Supabase Dashboard: ' photo
[[ -f "$photo" && -s "$photo" ]] || { echo 'Photo file unavailable or empty.' >&2; exit 2; }
photo=$(realpath "$photo")

run=$(mktemp -d /tmp/stage-catalog-acceptance.XXXXXXXX)
lock="$run/private"
mkdir -p "$lock" "$run/2.2.2" "$run/2.2.3"
server=''
cleanup() {
  rm -f -- "$lock/object.bin"
  if [[ -n "$server" ]]; then kill "$server" 2>/dev/null || true; fi
}
trap cleanup EXIT
cd "$run"
if command -v supabase >/dev/null; then cli=(supabase); else cli=(npx --yes supabase@2.78.1); fi
"${cli[@]}" init >/dev/null
sed -i 's/^project_id = .*/project_id = "stage-catalog-acceptance"/;s/^major_version = .*/major_version = 17/' supabase/config.toml
# Export definitions only. Never mount the recovered database in the preview stack.
docker exec -u postgres "$container" pg_dump -h /var/run/postgresql -U postgres -d "$db" --schema-only \
  --schema=public --schema=stage_operations --schema=stage_private |
  sed '/^CREATE SCHEMA public;$/d' > "$lock/schema.sql"
"${source_db[@]}" -c "
select format('CREATE POLICY %I ON storage.objects AS %s FOR %s TO %s%s%s;',policyname,permissive,cmd,
  (select string_agg(case when r='public' then 'PUBLIC' else quote_ident(r) end,', ') from unnest(roles) r),
  case when qual is null then '' else ' USING ('||qual||')' end,
  case when with_check is null then '' else ' WITH CHECK ('||with_check||')' end)
from pg_policies where schemaname='storage' and tablename='objects' and policyname like 'stage_asset%';
" > "$lock/storage-policies.sql"
[[ -s "$lock/storage-policies.sql" ]] || { echo 'No catalog Storage policies found in the recovered schema.' >&2; exit 2; }
"${source_db[@]}" -c "select row_to_json(o)::text from (select bucket_id,name from storage.objects where bucket_id in ('asset-photos','asset-documents')) o" > "$lock/object.json"
(
  cp -- "$photo" "$lock/object.bin"
  trap 'rm -f -- "$lock/object.bin"' EXIT
  GPG_TTY=$(tty)
  export GPG_TTY
  tar -C "$lock" -cf - object.json object.bin |
    gpg --symmetric --cipher-algo AES256 --output "$run/catalog-storage.tar.gpg"
)
printf 'Encrypted backup retained outside checkout: %s\n' "$run/catalog-storage.tar.gpg"

# Keep database and API ports local. Only the filtered preview proxy is forwarded.
"${cli[@]}" start -x studio,imgproxy,inbucket,edge-runtime,logflare,vector,supavisor,realtime > "$lock/stack.log" 2>&1 || {
  printf 'Local Supabase failed to start. Private log: %s\n' "$lock/stack.log" >&2; exit 1;
}
"${cli[@]}" status -o env > "$lock/supabase.env"
set -a
source "$lock/supabase.env"
set +a
[[ "${API_URL:-}" == 'http://127.0.0.1:54321' ]] || { echo 'Nonlocal Supabase API was refused.' >&2; exit 2; }
local_container=supabase_db_stage-catalog-acceptance
local_sql=(docker exec -i "$local_container" psql -Xq -v ON_ERROR_STOP=1 -U postgres -d postgres)
"${local_sql[@]}" --single-transaction < "$lock/schema.sql"
"${local_sql[@]}" --single-transaction < "$lock/storage-policies.sql"
gpg --decrypt "$run/catalog-storage.tar.gpg" | tar -C "$lock" -xf - object.bin
cmp -s "$photo" "$lock/object.bin"
node "$repo/tools/codespaces-catalog-acceptance.mjs" prepare "$run" "$lock/object.bin"
rm -f -- "$lock/object.bin"

cd "$repo"
git cat-file -e '3d5a65713093510530e7ff9ca6f69130877f1caf^{commit}'
for pair in '3d5a65713093510530e7ff9ca6f69130877f1caf 2.2.2' 'HEAD 2.2.3'; do
  read -r ref version <<< "$pair"
  git archive "$ref" index.html release.js offline.js manifest.webmanifest icons labels.js reservations.js tasks.js import-xlsx.js import-intake.js |
    tar -x -C "$run/$version"
done
git show HEAD:team-onboarding.js > "$run/2.2.3/team-onboarding.js"
export STAGE_PREVIEW_ROOT="$run"
node "$repo/tools/codespaces-catalog-acceptance.mjs" serve &
server=$!
for i in {1..20}; do curl -fsS http://127.0.0.1:4173/ >/dev/null 2>&1 && break; sleep .25; done
curl -fsS http://127.0.0.1:4173/ >/dev/null
gh codespace ports visibility 4173:private -c "$CODESPACE_NAME"
printf 'Private HTTPS preview: https://%s-4173.%s/\n' "$CODESPACE_NAME" "$GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN"
cat "$lock/synthetic-login"
printf '\nInstall 2.2.2 on iPhone and sign in. Press Enter here only after it is installed: '
read -r
printf '2.2.3\n' > "$run/version.next"
mv -- "$run/version.next" "$run/version"
printf 'Version 2.2.3 enabled. Leave this terminal open while testing the PWA.\n'
wait "$server"
