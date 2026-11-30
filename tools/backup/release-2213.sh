#!/usr/bin/env bash
set -euo pipefail
umask 077

if [[ $# != 2 || -z ${PGSERVICE:-} ]]; then
  printf 'Usage: PGSERVICE=stage_base_backup %s NEW_PRIVATE_BACKUP_DIR LOCAL_STORAGE_COPY_OR_FILE_OR_S3_REMOTE\n' "$0" >&2
  exit 2
fi
root=$(cd -- "$(dirname -- "$0")/../.." && pwd)
destination=$(realpath -m -- "$1")
storage_source=$2
container=${STAGE_RESTORE_CONTAINER:-stage-restore-test}
if [[ "$(docker inspect --type container --format '{{.State.Running}}:{{.HostConfig.NetworkMode}}' "$container")" != true:none ]]; then
  echo 'Start the existing isolated stage-restore-test container before running the backup.'
  exit 1
fi

temporary=$(mktemp -d)
trap 'rm -rf -- "$temporary"' EXIT
signature() {
  PGOPTIONS="-c default_transaction_read_only=on ${PGOPTIONS:-}" psql -XAtq -v before=true \
    < "$root/tools/backup/verify-rehearsal-2213.sql"
}
signature > "$temporary/production.signature"

if [[ -d "$storage_source" ]]; then
  storage=$storage_source
elif [[ -f "$storage_source" ]]; then
  # The one existing Storage object can be downloaded directly from Dashboard.
  readarray -t objects < <(psql -XAtq -F $'\t' -v ON_ERROR_STOP=1 -c \
    "select bucket_id||'/'||name,trim(both chr(34) from metadata->>'eTag') from storage.objects")
  [[ ${#objects[@]} == 1 ]] || { echo 'Use a complete Storage directory or a private S3 remote.'; exit 1; }
  IFS=$'\t' read -r object_path etag <<< "${objects[0]}"
  storage=$temporary/storage
  object_target=$(realpath -m -- "$storage/$object_path")
  [[ "$object_target" == "$storage/"* && "$etag" =~ ^[[:xdigit:]]{32}$ ]] || {
    echo 'Cannot verify this single-object download. Use a private S3 remote.'
    exit 1
  }
  actual=$(md5sum < "$storage_source")
  [[ "${actual%% *}" == "${etag,,}" ]] || { echo 'Storage download differs from the remote object.'; exit 1; }
  mkdir -p -- "$(dirname -- "$object_target")"
  cp -- "$storage_source" "$object_target"
else
  storage=$temporary/storage
  mkdir -- "$storage"
  rclone copy --quiet "$storage_source" "$storage"
  rclone check --download --one-way --quiet "$storage_source" "$storage"
fi

"$root/tools/backup/pre-release-backup.sh" "$destination" "$storage"
signature > "$temporary/production-after.signature"
cmp -s "$temporary/production.signature" "$temporary/production-after.signature" || {
  echo 'Production records changed during the backup. Rehearse a new backup during a quiet window.'
  exit 1
}
mkdir -- "$temporary/storage-restored"
gpg --decrypt "$destination/storage.tar.gpg" | tar -xf - -C "$temporary/storage-restored"
diff -qr -- "$storage" "$temporary/storage-restored" >/dev/null
echo 'PASS: encrypted Storage archive restored with matching file contents.'

gpg --decrypt "$destination/database.dump.gpg" |
  STAGE_REHEARSE_RELEASE=2.2.13 STAGE_RESTORE_EXPECTED_SIGNATURE_FILE="$temporary/production.signature" \
  "$root/tools/rehearse-production-restore.sh" -
printf 'PASS: Stage Base 2.2.13 backup and rehearsal. Commit: %s\n' "$(git -C "$root" rev-parse HEAD)"
