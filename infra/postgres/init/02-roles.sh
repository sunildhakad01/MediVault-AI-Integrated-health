#!/bin/sh
# First start only (docker-entrypoint-initdb.d). Creates the runtime roles with
# LOGIN when their password is provided; migration 13 grants their privileges.
set -eu
create() {
  role="$1"; pw="$2"
  [ -z "$pw" ] && return 0
  psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
    -v role="$role" -v pw="$pw" <<'SQL'
SELECT format('CREATE ROLE %I LOGIN PASSWORD %L', :'role', :'pw')
 WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'role') \gexec
SQL
}
create mv_owner "${MV_OWNER_PASSWORD:-}"
create mv_app "${MV_APP_PASSWORD:-}"
create mv_audit_sealer "${MV_AUDIT_SEALER_PASSWORD:-}"
create mv_ai_ro "${MV_AI_RO_PASSWORD:-}"
create mv_backup "${MV_BACKUP_PASSWORD:-}"
create mv_readonly_reporting "${MV_REPORTING_PASSWORD:-}"
create mv_monitor "${MV_MONITOR_PASSWORD:-}"
