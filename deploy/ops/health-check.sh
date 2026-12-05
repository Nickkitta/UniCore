#!/bin/sh
# Health check (task 8.7), every minute: GET /v1/health at the public address, through DNS, TLS and
# Caddy, as a phone sees it. 503 means the database is down. A failure goes to HC_HEALTH_URL at once;
# when the pings stop (the server or this container is down), Healthchecks.io alerts after its grace.
. /usr/local/lib/unicore/lib.sh

url=${HEALTH_URL:-}
if [ -z "$url" ]; then
  need UNICORE_DOMAIN
  url="https://$UNICORE_DOMAIN/v1/health"
fi

# curl retries a timeout and 5xx: a single slow answer is not an alert.
if result=$(curl -fsS -m 10 --retry 2 --retry-delay 5 -o /dev/null "$url" 2>&1); then
  hc_ping "${HC_HEALTH_URL:-}"
else
  echo "ops: $url failed: $result" >&2
  hc_ping "${HC_HEALTH_URL:-}" /fail "$url: $result"
  exit 1
fi
