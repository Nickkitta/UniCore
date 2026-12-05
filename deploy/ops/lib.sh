# Shared by the ops scripts: required settings, the mark of the last backup and the heartbeat ping.
# Sourced, not run: `. /usr/local/lib/unicore/lib.sh`.
set -eu

# Where backup writes the time (Unix seconds) of its last success: the ops_state volume, so the
# mark outlives a restart of the container.
last_backup_file=/state/last-backup-ok

# need NAME...: stops with exit code 2 if a setting is empty.
need() {
  for name in "$@"; do
    eval "value=\${$name:-}"
    if [ -z "$value" ]; then
      echo "ops: $name is not set (deploy/.env)" >&2
      exit 2
    fi
  done
}

# ping_heartbeat URL: GET to the heartbeat monitor of Tracker.ru. Does nothing without a URL; a
# failed ping is logged and never fails the job. The URL is not printed: anyone who knows it can
# report to the monitor.
ping_heartbeat() {
  url=$1
  [ -n "$url" ] || return 0
  if ! curl -fsS -m 10 --retry 3 -o /dev/null "$url"; then
    echo "ops: could not reach the heartbeat monitor" >&2
  fi
}
