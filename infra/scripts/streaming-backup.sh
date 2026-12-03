#!/bin/bash
# Daily backup of the streaming database (streaming-backup.timer).
#   Output : ${BACKUP_DIR:-/var/backups/streaming}/<db>-<UTC timestamp>.archive.gz
#   Keeps  : ${BACKUP_RETENTION_DAYS:-14} days locally.
#   Off-host: if BACKUP_OFFSITE_CMD is set (backup.env), it runs with the archive
#             path as $1, e.g. `rclone copy "$1" remote:streaming-backups`.
# Restore (stop api + worker first):
#   mongorestore --uri "$MONGODB_URI" --gzip --archive=<file> --drop --nsInclude "$MONGODB_DB.*"
set -euo pipefail
: "${MONGODB_URI:?}" "${MONGODB_DB:?}"
dir="${BACKUP_DIR:-/var/backups/streaming}"
mkdir -p "${dir}"
file="${dir}/${MONGODB_DB}-$(date -u +%Y%m%dT%H%M%SZ).archive.gz"
mongodump --uri "${MONGODB_URI}" --db "${MONGODB_DB}" --gzip --archive="${file}.partial"
mv "${file}.partial" "${file}"
# A backup that cannot be read is not a backup.
mongorestore --gzip --archive="${file}" --dryRun --quiet
find "${dir}" -name "${MONGODB_DB}-*.archive.gz" -mtime "+${BACKUP_RETENTION_DAYS:-14}" -delete
if [ -n "${BACKUP_OFFSITE_CMD:-}" ]; then
  /bin/sh -c "${BACKUP_OFFSITE_CMD}" offsite "${file}"
fi
echo "backup ok: ${file} ($(du -h "${file}" | cut -f1))"
