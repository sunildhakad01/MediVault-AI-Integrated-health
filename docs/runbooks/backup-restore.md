# Runbook — backup and restore

**Targets:** RPO ≤ 5 min · RTO ≤ 30 min. Last measured: [restore drill](../validation/reports/restore-drill-2026-10-02.md)
(lab, small data). Re-run the drill after every schema phase and before any release.

## What runs
| Piece | Where | Schedule |
|---|---|---|
| WAL archiving | `postgres` (`archive_command = pgbackrest archive-push`, `archive_timeout = 60`) | continuous; a segment ships at least every 60 s |
| Full backup → repo1 | `pgbackrest` scheduler (single instance) | Sunday 01:00 IST |
| Differential → repo1 | same | every other day 01:00 IST |
| Monthly archive full → repo2 | same | 1st of month 02:00 IST |
| Expiry | pgBackRest after each backup | repo1: 35 days of fulls; repo2: 12 fulls |

Repository: S3-compatible bucket `pgbackrest`, every file encrypted (`aes-256-cbc`, key `BACKUP_CIPHER_PASS`).
Lab = SeaweedFS in compose; production = India-region bucket (human-owned, brief §4.9).
**Clinical data is never auto-deleted** — retention applies only to backup copies.

## Check health
```
docker compose -f compose.yml -f compose.dev.yml exec pgbackrest pgbackrest --stanza=medivault info
docker compose -f compose.yml -f compose.dev.yml exec pgbackrest pgbackrest --stanza=medivault check
docker compose -f compose.yml -f compose.dev.yml logs --tail 20 pgbackrest
```
Alert (Phase 12) when the newest backup is older than 26 h or `pg_stat_archiver.failed_count` rises.

## Take a backup now
`sh scripts/dr/backup-now.sh full` (or `diff` / `incr`).

## Restore drill (non-destructive)
`bash scripts/dr/restore-drill.sh` — restores into a throwaway container, compares checksums
with live, runs `prisma migrate status`, writes `docs/validation/reports/restore-drill-<date>.md`.

## Real restore (data loss on the primary)
1. Declare the incident (incident-response runbook); stop writes: `docker compose ... stop api web`.
2. Keep the damaged volume for forensics: `docker compose ... stop postgres pgbackrest`
   and **rename**, never delete, the `pg17_data` volume (create a new volume for the restore).
3. Restore into the new volume with the primary's settings:
   ```
   docker run --rm --user postgres -v <new_volume>:/var/lib/postgresql/data \
     --network medivault-network --env-file <file with PGBACKREST_* vars> \
     --entrypoint pgbackrest medivault-postgres:17 --stanza=medivault --repo=1 restore
   ```
   Point-in-time: add `--type=time "--target=2026-10-02 10:15:00+05:30" --target-action=promote`.
4. Point `pg17_data` at the new volume (compose override) and start `postgres`. Recovery refuses
   to start if `max_connections` (or other `max_*` settings) are lower than on the old primary.
5. Verify: `prisma migrate status`; row counts on key tables; application smoke test.
6. Start `pgbackrest`, then **take a full backup** (new timeline); start `api` and `web`.
7. Record times and data-loss window in the incident report.

## Keys and access
- `BACKUP_CIPHER_PASS` lives only in the secret store / root `.env`. Without it backups are unreadable:
  keep an offline copy under dual control. Rotation = new stanza + full backup (old backups keep the old key).
- The `pgbackrest` S3 identity can only read/write its bucket; the S3 admin identity is not used by any service.

## Known limits
Lab drill data is ~64 MB; production RTO must be re-measured on production-sized data.
The scheduler runs as the bootstrap superuser (`pg1-user=medivault`); a dedicated `mv_backup`
login with the needed grants is a Phase 12 hardening item.
