#!/bin/sh
# Single-instance backup scheduler (Asia/Kolkata wall clock):
#   01:00 Sunday  full (repo1)      01:00 other days  differential (repo1)
#   02:00 on the 1st  full (repo2, monthly archive)
# pgBackRest expires old backups after each run per the retention settings.
set -eu
export TZ="${TZ:-Asia/Kolkata}"
STANZA=medivault
STATE=/var/lib/pgbackrest/scheduler.state
log() { echo "$(date -Iseconds) scheduler: $*"; }

until pgbackrest --stanza=$STANZA --log-level-console=warn check >/dev/null 2>&1; do
  if pgbackrest --stanza=$STANZA stanza-create >/dev/null 2>&1; then log "stanza ready"; else log "waiting for database / repository"; sleep 15; fi
done

# Backup age for Prometheus (Phase 12.4): node-exporter's textfile collector reads this file
# from its own volume (the backup state directory stays private). Written atomically every 5 minutes and after each backup.
METRICS_DIR=/var/lib/mv-metrics
metrics() {
  mkdir -p "$METRICS_DIR"
  info=$(pgbackrest --stanza=$STANZA info --output=json 2>/dev/null || true)
  newest=$(printf '%s' "$info" | grep -o '"stop":[0-9]*' | cut -d: -f2 | sort -n | tail -1)
  {
    echo '# HELP mv_backup_last_success_timestamp_seconds Finish time of the newest complete backup.'
    echo '# TYPE mv_backup_last_success_timestamp_seconds gauge'
    [ -n "$newest" ] && echo "mv_backup_last_success_timestamp_seconds $newest"
    echo '# HELP mv_backup_info_ok 1 when pgBackRest info could be read.'
    echo '# TYPE mv_backup_info_ok gauge'
    if [ -n "$info" ]; then echo 'mv_backup_info_ok 1'; else echo 'mv_backup_info_ok 0'; fi
  } > "$METRICS_DIR/pgbackrest.prom.tmp"
  mv "$METRICS_DIR/pgbackrest.prom.tmp" "$METRICS_DIR/pgbackrest.prom"
}

run() { # $1 = label, rest = pgbackrest args
  label=$1; shift
  log "start $label"
  if pgbackrest --stanza=$STANZA "$@" backup; then log "done $label"; metrics; else log "FAILED $label"; fi
}

# No backup yet: take a full immediately so the WAL chain is restorable.
if ! pgbackrest --stanza=$STANZA --repo=1 info --output=json | grep -q '"label"'; then run "initial full" --repo=1 --type=full; fi

touch "$STATE"
tick=0
while true; do
  if [ $((tick % 5)) -eq 0 ]; then metrics; fi
  tick=$((tick + 1))
  today=$(date +%F); hm=$(date +%H%M); dow=$(date +%u); dom=$(date +%d)
  if [ "$hm" -ge 0100 ] && ! grep -q "^daily $today$" "$STATE"; then
    if [ "$dow" = 7 ]; then run "weekly full" --repo=1 --type=full; else run "daily diff" --repo=1 --type=diff; fi
    echo "daily $today" >> "$STATE"
  fi
  if [ "$dom" = 01 ] && [ "$hm" -ge 0200 ] && ! grep -q "^monthly $today$" "$STATE"; then
    run "monthly full" --repo=2 --type=full
    echo "monthly $today" >> "$STATE"
  fi
  sleep 60
done
