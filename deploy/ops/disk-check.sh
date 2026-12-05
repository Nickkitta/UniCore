#!/bin/sh
# Disk check (task 8.7), every 10 minutes: at DISK_ALERT_PERCENT (80 by default) or more on the
# disk of the containers (/) or of the photos, reports a failure to HC_DISK_URL; otherwise a ping,
# so a silent server is noticed too.
. /usr/local/lib/unicore/lib.sh

limit=${DISK_ALERT_PERCENT:-80}
report=
worst=0
for path in / /photos; do
  used=$(df -P "$path" | awk 'NR == 2 { sub("%", "", $5); print $5 }')
  report="$report$path $used%; "
  if [ "$used" -gt "$worst" ]; then worst=$used; fi
done

if [ "$worst" -ge "$limit" ]; then
  echo "ops: disk is ${worst}% full, the limit is ${limit}%: $report" >&2
  hc_ping "${HC_DISK_URL:-}" /fail "disk ${worst}% full (limit ${limit}%): $report"
  exit 1
fi
hc_ping "${HC_DISK_URL:-}" "" "$report"
