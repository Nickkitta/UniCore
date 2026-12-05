# Scheduled jobs of the production server (deploy/docker-compose.prod.yml), run by busybox crond:
# the nightly backup with restic and the heartbeat to Tracker.ru, sent only while the disks have
# room and the last backup is fresh. Built from postgres:18-alpine for pg_dump and pg_restore of
# the same major as the database.
FROM postgres:18-alpine

RUN apk add --no-cache restic curl tzdata

COPY lib.sh /usr/local/lib/unicore/lib.sh
COPY backup.sh /usr/local/bin/backup
COPY restore.sh /usr/local/bin/restore
COPY heartbeat.sh /usr/local/bin/heartbeat
COPY crontab /etc/crontabs/root

# CRLF from a Windows checkout would break sh and crond. /photos belongs to node (uid 1000) of the
# api image, so the photos volume is the server's to write whichever container mounts it first.
# /state keeps the mark of the last successful backup (the ops_state volume).
RUN sed -i 's/\r$//' /usr/local/lib/unicore/lib.sh /usr/local/bin/backup /usr/local/bin/restore \
      /usr/local/bin/heartbeat /etc/crontabs/root \
  && chmod 755 /usr/local/bin/backup /usr/local/bin/restore /usr/local/bin/heartbeat \
  && mkdir -p /photos /state && chown 1000:1000 /photos

# Not the postgres entrypoint: this container runs no database.
ENTRYPOINT []
CMD ["crond", "-f"]
