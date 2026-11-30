#!/usr/bin/env bash
set -euo pipefail
umask 077

if [[ $# != 1 || -z ${PGSERVICE:-} ]]; then
  printf 'Usage: PGSERVICE=stage_base_backup %s NEW_PRIVATE_BACKUP_DIR\n' "$0" >&2
  exit 2
fi
root=$(cd -- "$(dirname -- "$0")/../.." && pwd)
destination=$(realpath -m -- "$1")
case "$destination/" in "$root/"*) echo 'Choose a backup directory outside the repository.'; exit 2;; esac
container=${STAGE_RESTORE_CONTAINER:-stage-restore-test}
if [[ "$(docker inspect --type container --format '{{.State.Running}}:{{.HostConfig.NetworkMode}}' "$container")" != true:none ]]; then
  echo 'Start the existing isolated stage-restore-test container.'
  exit 1
fi
[[ $(pg_dump --version) =~ \)\ 17\. ]] || { echo 'Use PostgreSQL client 17.'; exit 2; }

temporary=$(mktemp -d)
trap 'rm -rf -- "$temporary"' EXIT
export PGOPTIONS="${PGOPTIONS:-} -c default_transaction_read_only=on"
GPG_TTY=$(tty)
export GPG_TTY

snapshot() {
  cat "$root/tools/backup/verify-rehearsal-2213.sql" "$root/tools/backup/verify-rehearsal-2214.sql" |
    psql -XAtq -v before=false -v candidate_applied=false
}
snapshot > "$temporary/production.signature"
mkdir -- "$destination"
pg_dump --format=custom | gpg --symmetric --cipher-algo AES256 --output "$temporary/database.dump.gpg"
pg_dumpall --roles-only --no-role-passwords --database=postgres |
  gpg --symmetric --cipher-algo AES256 --output "$temporary/roles.sql.gpg"
gpg --decrypt "$temporary/roles.sql.gpg" >/dev/null
mv -- "$temporary/database.dump.gpg" "$temporary/roles.sql.gpg" "$destination/"
(
  cd "$destination"
  sha256sum database.dump.gpg roles.sql.gpg > SHA256SUMS
  sha256sum -c SHA256SUMS
)
gpg --decrypt "$destination/database.dump.gpg" |
  STAGE_REHEARSE_RELEASE=2.2.14 STAGE_RESTORE_EXPECTED_SIGNATURE_FILE="$temporary/production.signature" \
  "$root/tools/rehearse-production-restore.sh" -
snapshot > "$temporary/production-after.signature"
cmp -s "$temporary/production.signature" "$temporary/production-after.signature" || {
  echo 'Production records changed during the rehearsal. Rehearse an up-to-date backup.'
  exit 1
}
printf 'Verified commit: %s\n' "$(git -C "$root" rev-parse HEAD)"
printf 'Production fingerprint: '
sha256sum < "$temporary/production.signature"
