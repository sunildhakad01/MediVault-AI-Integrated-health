#!/bin/sh
# Enables LOGIN for the database roles on an existing cluster, with passwords from
# the root .env (MV_*_PASSWORD). Idempotent; never prints a password.
#   sh scripts/db/set-role-passwords.sh
set -eu
cd "$(dirname "$0")/../.."
set -a; . ./.env; set +a
dc="docker compose -f compose.yml -f compose.dev.yml"
for pair in mv_owner:MV_OWNER_PASSWORD mv_app:MV_APP_PASSWORD mv_audit_sealer:MV_AUDIT_SEALER_PASSWORD \
            mv_ai_ro:MV_AI_RO_PASSWORD mv_backup:MV_BACKUP_PASSWORD mv_readonly_reporting:MV_REPORTING_PASSWORD \
            mv_monitor:MV_MONITOR_PASSWORD; do
  role=${pair%%:*}; var=${pair#*:}
  eval "pw=\${$var:-}"
  if [ -z "$pw" ]; then echo "skip $role ($var not set)"; continue; fi
  printf "ALTER ROLE %s LOGIN PASSWORD '%s';\n" "$role" "$pw" \
    | $dc exec -T postgres psql -q -v ON_ERROR_STOP=1 -U medivault -d medivault >/dev/null
  echo "login enabled: $role"
done
