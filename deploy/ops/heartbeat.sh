#!/bin/sh
# Heartbeat (task 8.7), every 10 minutes: pings HEARTBEAT_URL only when all is well — the disks
# below DISK_ALERT_PERCENT (80) and the last successful backup at most BACKUP_MAX_AGE_HOURS (26)
# ago. When the pings stop — a full disk, a failed or missed backup, this container or the whole
# server down — Tracker.ru alerts; the reason is in `docker compose logs ops`.
. /usr/local/lib/unicore/lib.sh

problems=

limit=${DISK_ALERT_PERCENT:-80}
for path in / /photos; do
  used=$(df -P "$path" | awk 'NR == 2 { sub("%", "", $5); print $5 }')
  if [ "$used" -ge "$limit" ]; then
    problems="${problems}disk $path is ${used}% full (limit ${limit}%); "
  fi
done

max_age=$((${BACKUP_MAX_AGE_HOURS:-26} * 3600))
if [ -f "$last_backup_file" ]; then
  age=$(($(date +%s) - $(cat "$last_backup_file")))
  if [ "$age" -gt "$max_age" ]; then
    problems="${problems}the last successful backup was $((age / 3600)) h ago; "
  fi
else
  problems="${problems}no successful backup yet: docker compose exec ops backup; "
fi

if [ -n "$problems" ]; then
  echo "ops: heartbeat withheld: $problems" >&2
  exit 1
fi
ping_heartbeat "${HEARTBEAT_URL:-}"
