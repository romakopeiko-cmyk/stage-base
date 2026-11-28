#!/usr/bin/env bash
set -euo pipefail
umask 077

if [[ $# != 2 || ! -d "$2" ]]; then
  printf 'Usage: %s NEW_PRIVATE_BACKUP_DIR VERIFIED_STORAGE_COPY_DIR\n' "$0" >&2
  exit 2
fi
[[ -n ${PGSERVICE:-} ]] || { echo 'Configure the Production libpq service first (PGSERVICE).'; exit 2; }
for tool in psql pg_dump pg_dumpall pg_restore gpg tar sha256sum realpath; do
  command -v "$tool" >/dev/null
done
repo=$(cd -- "$(dirname -- "$0")/../.." && pwd)
destination=$(realpath -m -- "$1")
case "$destination/" in "$repo/"*) echo 'Choose a backup directory outside the repository.'; exit 2;; esac
storage=$(realpath -- "$2")
case "$destination/" in "$storage/"*) echo 'Backup directory must be outside the Storage copy.'; exit 2;; esac

version=$(pg_dump --version)
[[ "$version" =~ \)\ 17\. ]] || { echo 'Use PostgreSQL client 17.'; exit 2; }
out=$(psql -XAtq -v ON_ERROR_STOP=1 -c "select current_setting('server_version_num')::int/10000, current_database(), count(*) from stage_operations.import_items group by 1,2")
[[ "$out" == '17|postgres|1063' ]] || { echo 'Expected PostgreSQL 17 and the Stage Base Production catalog.'; exit 2; }
local_count=$(find "$storage" -type f -printf . | wc -c)
storage_manifest() {
  psql -XAtq -F $'\t' -v ON_ERROR_STOP=1 -c "select bucket_id||'/'||name, coalesce(metadata->>'size','')
    from storage.objects order by bucket_id,name"
}
inventory=$(storage_manifest)
remote_count=$(psql -XAtq -v ON_ERROR_STOP=1 -c 'select count(*) from storage.objects')
[[ "$local_count" == "$remote_count" ]] || { echo 'Storage copy file count differs from Production.'; exit 2; }
if [[ -n "$inventory" ]]; then
  while IFS=$'\t' read -r name size; do
    [[ -n "$name" ]] || continue
    file=$(realpath -e -- "$storage/$name" 2>/dev/null) || { echo 'The Storage copy has a missing path.'; exit 2; }
    [[ "$file" == "$storage/"* && -f "$file" ]] || { echo 'Invalid Storage copy path.'; exit 2; }
    if [[ "$size" =~ ^[0-9]+$ && $(stat -c %s -- "$file") != "$size" ]]; then
      echo 'The Storage copy has a byte count mismatch.'
      exit 2
    fi
  done <<< "$inventory"
fi
migration_state() {
  psql -XAtq -v ON_ERROR_STOP=1 -c "select 'migrations='||count(*)||', last='||max(version) from supabase_migrations.schema_migrations"
}
before=$(migration_state)

mkdir -- "$destination"
pending=$(mktemp -d "$destination/.pending.XXXXXXXX")
trap 'rm -rf -- "$pending"' EXIT
GPG_TTY=$(tty)
export GPG_TTY
encrypt() { gpg --symmetric --cipher-algo AES256 --output "$1"; }
pg_dump --format=custom | encrypt "$pending/database.dump.gpg"
pg_dumpall --roles-only --no-role-passwords --database=postgres | encrypt "$pending/roles.sql.gpg"
tar -C "$storage" -cf - . | encrypt "$pending/storage.tar.gpg"

gpg --decrypt "$pending/database.dump.gpg" | pg_restore --list > "$pending/archive.list"
for entry in 'TABLE DATA auth users' 'TABLE DATA public assets' 'TABLE DATA stage_operations import_items' 'TABLE DATA storage objects' 'TABLE DATA supabase_migrations schema_migrations'; do
  grep -Fq "$entry" "$pending/archive.list" || { printf 'Missing archive entry: %s\n' "$entry"; exit 1; }
done
gpg --decrypt "$pending/roles.sql.gpg" > /dev/null
gpg --decrypt "$pending/storage.tar.gpg" | tar -C "$storage" -df -
after=$(migration_state)
[[ "$before" == "$after" && "$inventory" == "$(storage_manifest)" ]] || { echo 'Production changed during the backup. Retry during a quiet window.'; exit 1; }
printf '%s\n' "$after" > "$pending/verification.txt"
printf 'storage_files=%s\n' "$local_count" >> "$pending/verification.txt"
(
  cd "$pending"
  sha256sum database.dump.gpg roles.sql.gpg storage.tar.gpg verification.txt > SHA256SUMS
  sha256sum -c SHA256SUMS
)
for item in database.dump.gpg roles.sql.gpg storage.tar.gpg verification.txt SHA256SUMS; do
  mv -- "$pending/$item" "$destination/$item"
done
printf 'PASS: encrypted archive integrity and database contents. Private directory: %s\n' "$destination"
cat "$destination/verification.txt"
