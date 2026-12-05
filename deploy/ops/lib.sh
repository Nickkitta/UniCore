# Shared by the ops scripts: required settings and pings to Healthchecks.io.
# Sourced, not run: `. /usr/local/lib/unicore/lib.sh`.
set -eu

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

# hc_ping URL [SUFFIX] [BODY]: tells Healthchecks.io about a run (SUFFIX /start or /fail, BODY shown
# in the check's log). Does nothing without a URL; a failed ping is logged and never fails the job.
# The URL is not printed: anyone who knows it can report to the check.
hc_ping() {
  url=$1
  suffix=${2:-}
  body=${3:-}
  [ -n "$url" ] || return 0
  if ! curl -fsS -m 10 --retry 3 -o /dev/null --data-raw "$body" "$url$suffix"; then
    echo "ops: could not reach Healthchecks.io" >&2
  fi
}
