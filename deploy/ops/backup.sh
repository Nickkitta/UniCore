#!/bin/sh
# Nightly backup (task 8.6), run by crond at 03:30 or by hand: `docker compose exec ops backup`.
# The database dump and the photos go to the restic repository RESTIC_REPOSITORY (S3 of another
# provider), encrypted with RESTIC_PASSWORD; snapshots older than BACKUP_KEEP_DAILY days are removed.
# A success writes its time to the mark that heartbeat checks: a failed or missed night stops the
# heartbeat, and Tracker.ru alerts.
. /usr/local/lib/unicore/lib.sh
need RESTIC_REPOSITORY RESTIC_PASSWORD PGPASSWORD

# A fixed host: the container's own name changes when it is recreated, and `forget` keeps the
# snapshots of each host apart, so the old ones would never be removed.
host=unicore
output=$(mktemp)
trap 'rm -f "$output"' EXIT

# --stdin-from-command fails the snapshot when pg_dump fails, unlike a pipe.
if restic backup --host "$host" --tag db --stdin-from-command --stdin-filename unicore.dump -- \
  pg_dump --format=custom --host=postgres --username=unicore --dbname=unicore >"$output" 2>&1 &&
  restic backup --host "$host" --tag photos /photos >>"$output" 2>&1 &&
  restic forget --host "$host" --keep-daily "${BACKUP_KEEP_DAILY:-14}" --prune >>"$output" 2>&1 &&
  restic check >>"$output" 2>&1; then
  cat "$output"
  date +%s >"$last_backup_file.tmp" && mv "$last_backup_file.tmp" "$last_backup_file"
  echo "ops: backup done"
else
  status=$?
  cat "$output" >&2
  echo "ops: backup failed" >&2
  exit "$status"
fi
