# PostgreSQL 17 + pgBackRest (WAL archiving and backups to the S3-compatible repository).
# Build from the repository root:  docker build -f infra/postgres/Dockerfile .
# /var/lib/mv-metrics: the scheduler's backup-age metric for node-exporter, in its own
# world-readable directory (the backup state directory stays 750).
FROM postgres:17-bookworm@sha256:639ab7ceb90e13123085b741fb31ef493fba25463002f6da665352e7b534b652
RUN apt-get update \
 && apt-get install -y --no-install-recommends pgbackrest ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && mkdir -p /var/log/pgbackrest /var/lib/pgbackrest /var/spool/pgbackrest /etc/pgbackrest /var/lib/mv-metrics \
 && chown -R postgres:postgres /var/log/pgbackrest /var/lib/pgbackrest /var/spool/pgbackrest /var/lib/mv-metrics \
 && chmod 0755 /var/lib/mv-metrics
COPY infra/pgbackrest/pgbackrest.conf /etc/pgbackrest/pgbackrest.conf
COPY --chmod=0755 infra/pgbackrest/scheduler.sh /usr/local/bin/pgbackrest-scheduler
