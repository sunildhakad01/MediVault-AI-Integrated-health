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

run() { # $1 = label, rest = pgbackrest args
  label=$1; shift
  log "start $label"
  if pgbackrest --stanza=$STANZA "$@" backup; then log "done $label"; else log "FAILED $label"; fi
}

# No backup yet: take a full immediately so the WAL chain is restorable.
if ! pgbackrest --stanza=$STANZA --repo=1 info --output=json | grep -q '"label"'; then run "initial full" --repo=1 --type=full; fi

touch "$STATE"
while true; do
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
