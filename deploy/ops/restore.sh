#!/bin/sh
# Restores the database and the photos from the restic repository (task 8.6):
#
#   docker compose up -d --wait postgres     # without api: it must not write during the restore
#   docker compose run --rm ops restore      # the latest snapshots; or `restore <snapshot id>`
#   docker compose up -d --wait              # api starts on the restored data
#
# The database is replaced in one transaction (pg_restore --clean --single-transaction), so a
# failed restore leaves it as it was. Photos are written over the files with the same names.
. /usr/local/lib/unicore/lib.sh
need RESTIC_REPOSITORY RESTIC_PASSWORD PGPASSWORD

snapshot=${1:-latest}
host=unicore

if curl -fsS -m 3 -o /dev/null http://api:3000/v1/health 2>/dev/null; then
  echo "ops: api is running, stop it first: docker compose stop api" >&2
  exit 1
fi

dump=$(mktemp)
trap 'rm -f "$dump"' EXIT

echo "ops: restoring the database from snapshot $snapshot"
restic dump --host "$host" --tag db "$snapshot" /unicore.dump >"$dump"
pg_restore --clean --if-exists --no-owner --no-privileges --single-transaction --exit-on-error \
  --host=postgres --username=unicore --dbname=unicore "$dump"

echo "ops: restoring the photos from snapshot $snapshot"
restic restore --host "$host" --tag photos "$snapshot" --target /

echo "ops: restored; start the server: docker compose up -d --wait"
