# PostgreSQL 17 + pgBackRest (WAL archiving and backups to the S3-compatible repository).
# Build from the repository root:  docker build -f infra/postgres/Dockerfile .
FROM postgres:17-bookworm
RUN apt-get update \
 && apt-get install -y --no-install-recommends pgbackrest ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && mkdir -p /var/log/pgbackrest /var/lib/pgbackrest /var/spool/pgbackrest /etc/pgbackrest \
 && chown -R postgres:postgres /var/log/pgbackrest /var/lib/pgbackrest /var/spool/pgbackrest
COPY infra/pgbackrest/pgbackrest.conf /etc/pgbackrest/pgbackrest.conf
COPY --chmod=0755 infra/pgbackrest/scheduler.sh /usr/local/bin/pgbackrest-scheduler
