#!/usr/bin/env bash
# Restore drill (brief §6 Phase 2.6, V9): restores the latest backup + archived WAL
# into a brand-new, empty PostgreSQL container and proves it matches the live
# database. The restored server must run with the primary's settings (recovery
# refuses e.g. a lower max_connections). Measures RTO (restore start → verified) and RPO (last committed
# marker present after restore). Writes docs/validation/reports/restore-drill-<date>.md.
#   bash scripts/dr/restore-drill.sh
# Another stack (e.g. the compose test stack, with its larger data):
#   DRILL_COMPOSE="docker compose -p medivault-test -f compose.yml -f compose.test.yml" bash scripts/dr/restore-drill.sh
set -euo pipefail
cd "$(dirname "$0")/../.."
set -a; . ./.env; set +a

DC="${DRILL_COMPOSE:-docker compose -f compose.yml -f compose.dev.yml}"
NAME=mv-restore-drill
VOL=mv_restore_drill_data
DATE=$(date +%F)
REPORT=docs/validation/reports/restore-drill-$DATE.md
TABLES="users hospitals doctors patients appointments prescriptions invoices consent_grants access_audit lab_orders data_quality_issues _prisma_migrations"

live()     { $DC exec -T postgres psql -U medivault -d medivault -Atq -c "$1"; }
restored() { docker exec "$NAME" psql -U medivault -d medivault -Atq -c "$1"; }
now()      { date +%s; }
checksums() { # $1 = live|restored
  for t in $TABLES; do
    # Sealing columns are left out: on a running system the sealer goes on after the archived WAL ends.
    # The restored chain itself is verified below.
    printf '%s %s\n' "$t" "$($1 "SELECT count(*) || ':' || coalesce(md5(string_agg(h, '' ORDER BY h)), '-') FROM (SELECT md5((to_jsonb(x) - 'prevHash' - 'rowHash' - 'sealedAt')::text) AS h FROM \"$t\" x) s")"
  done
}
cleanup() { docker rm -f "$NAME" >/dev/null 2>&1 || true; docker volume rm -f "$VOL" >/dev/null 2>&1 || true; }
trap cleanup EXIT

echo "1/5 marker + WAL switch"
MARKER="drill-$(date -u +%Y%m%dT%H%M%SZ)"
live "INSERT INTO system_config (key, value, \"updatedBy\", \"updatedAt\") VALUES ('dr_probe', '$MARKER', 'restore-drill', now())
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, \"updatedAt\" = now()" >/dev/null
MARKER_AT=$(now)
WAL=$(live "SELECT pg_walfile_name(pg_current_wal_lsn())")
live "SELECT pg_switch_wal()" >/dev/null
until [ "$(live "SELECT coalesce(last_archived_wal >= '$WAL', false) FROM pg_stat_archiver")" = t ]; do
  [ $(( $(now) - MARKER_AT )) -gt 300 ] && { echo "WAL not archived within 300 s"; exit 1; }
  sleep 2
done
ARCHIVED_AT=$(now)
checksums live > /tmp/mv-drill-live.txt

echo "2/5 restore into an empty container (RTO clock starts)"
cleanup
T0=$(now)
docker volume create "$VOL" >/dev/null
docker run -d --name "$NAME" --network medivault-network \
  -e PGBACKREST_REPO1_S3_KEY="$BACKUP_S3_ACCESS_KEY" -e PGBACKREST_REPO1_S3_KEY_SECRET="$BACKUP_S3_SECRET_KEY" \
  -e PGBACKREST_REPO1_CIPHER_PASS="$BACKUP_CIPHER_PASS" \
  -e PGBACKREST_REPO2_S3_KEY="$BACKUP_S3_ACCESS_KEY" -e PGBACKREST_REPO2_S3_KEY_SECRET="$BACKUP_S3_SECRET_KEY" \
  -e PGBACKREST_REPO2_CIPHER_PASS="$BACKUP_CIPHER_PASS" \
  -v "$VOL":/var/lib/postgresql/data --user postgres --entrypoint sh medivault-postgres:17 \
  -c 'pgbackrest --stanza=medivault --repo=1 --archive-mode=off --log-level-console=info restore && exec postgres -c archive_mode=off -c max_connections=150 -c shared_preload_libraries=pg_stat_statements' >/dev/null
until docker exec "$NAME" pg_isready -U medivault -d medivault >/dev/null 2>&1 && [ "$(restored 'SELECT pg_is_in_recovery()' 2>/dev/null)" = f ]; do
  docker ps --filter "name=$NAME" --format '{{.Status}}' | grep -q Up || { docker logs "$NAME" | tail -20; exit 1; }
  sleep 2
done
T1=$(now)

echo "3/5 verify data"
checksums restored > /tmp/mv-drill-restored.txt
MARKER_OK=$([ "$(restored "SELECT value FROM system_config WHERE key = 'dr_probe'")" = "$MARKER" ] && echo yes || echo no)
DIFF=$(diff /tmp/mv-drill-live.txt /tmp/mv-drill-restored.txt || true)

echo "4/5 prisma migrate status against the restored database"
MIGRATE=$(docker run --rm --network medivault-network \
  -e DATABASE_URL="postgresql://medivault:$POSTGRES_PASSWORD@$NAME:5432/medivault" \
  --entrypoint sh medivault-api -c 'cd /repo/backend && npx prisma migrate status' 2>&1 | grep -iE 'up to date|have not yet been applied|failed|error' | head -3 | tr '\n' ' ')
T2=$(now)

echo "4b/5 audit chains on the restored database"
AUDIT=$(docker run --rm --network medivault-network \
  -e MIGRATION_DATABASE_URL="postgresql://medivault:$POSTGRES_PASSWORD@$NAME:5432/medivault" -e AUDIT_SEALER_DATABASE_URL="postgresql://medivault:$POSTGRES_PASSWORD@$NAME:5432/medivault" \
  --entrypoint sh medivault-api -c 'cd /repo/backend && node scripts/audit-verify.mts' 2>&1 | grep -E 'OK|BROKEN|could not run' | tr '\n' ';')

RTO=$((T2 - T0)); ARCHIVE_LAG=$((ARCHIVED_AT - MARKER_AT))
STATUS=PASS
{ [ "$MARKER_OK" = yes ] && [ -z "$DIFF" ] && echo "$MIGRATE" | grep -q "up to date" && [ $RTO -le 1800 ] && echo "$AUDIT" | grep -q OK && ! echo "$AUDIT" | grep -qE 'BROKEN|could not run'; } || STATUS=FAIL

echo "5/5 report → $REPORT"
{
  echo "# Restore drill — $DATE — $STATUS"
  echo
  echo "Generated by \`scripts/dr/restore-drill.sh\` at $(git rev-parse --short HEAD). Lab: pgBackRest $(docker exec "$NAME" pgbackrest version | awk '{print $2}'), repository = SeaweedFS S3 (encrypted, aes-256-cbc). Stack: \`$DC\`."
  echo
  echo "| Measure | Target | Result |"
  echo "|---|---|---|"
  echo "| RTO (empty container → restored, verified) | ≤ 30 min | **${RTO} s** (restore + WAL replay $((T1 - T0)) s, verification $((T2 - T1)) s) |"
  echo "| RPO (last committed marker present after restore) | ≤ 5 min | marker present: **$MARKER_OK**; commit → archived in ${ARCHIVE_LAG} s (archive_timeout = 60 s) |"
  echo "| Table row counts + content checksums (${TABLES// /, }) | identical | $([ -z "$DIFF" ] && echo identical || echo DIFFERENT) |"
  echo "| \`prisma migrate status\` on restored DB | up to date | ${MIGRATE} |"
  echo "| Audit hash chains on the restored DB (after the RTO clock) | verify | ${AUDIT} |"
  echo
  echo "## Checksums (md5 of row hashes)"
  echo
  echo "| Table | Rows | md5 |"
  echo "|---|---|---|"
  sed -E 's/^([^ ]+) ([^:]*):(.*)$/| \1 | \2 | \3 |/' /tmp/mv-drill-restored.txt
  [ -n "$DIFF" ] && { echo; echo '## Differences'; echo '```'; echo "$DIFF"; echo '```'; }
  echo
  echo "Scope: lab data ($(restored "SELECT pg_size_pretty(pg_database_size('medivault'))")). Production RTO must be re-measured on production-sized data (human-owned, brief §4.9)."
} > "$REPORT"
cat "$REPORT" | head -12
[ "$STATUS" = PASS ]
