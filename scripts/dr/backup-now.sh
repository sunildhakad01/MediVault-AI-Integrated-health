#!/bin/sh
# On-demand backup through the single scheduler container.
#   sh scripts/dr/backup-now.sh [full|diff|incr]   (default: diff)
set -eu
cd "$(dirname "$0")/../.."
type="${1:-diff}"
case "$type" in full|diff|incr) ;; *) echo "usage: $0 [full|diff|incr]" >&2; exit 2 ;; esac
docker compose -f compose.yml -f compose.dev.yml exec -T pgbackrest \
  pgbackrest --stanza=medivault --repo=1 --type="$type" --log-level-console=info backup
docker compose -f compose.yml -f compose.dev.yml exec -T pgbackrest pgbackrest --stanza=medivault info
