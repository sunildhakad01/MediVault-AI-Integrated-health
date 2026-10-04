# Retiring Hyperledger Fabric data in an environment

The code no longer uses Fabric (brief §3.2). Each database still holds what the old
integration wrote until migration `20261006000002_retire_fabric` drops it. That migration
refuses to run while Fabric rows exist without a recorded export, so nothing is lost by
accident.

## Steps (per environment, owner connection)

1. Back up the database (pgBackRest, see [backup-restore.md](backup-restore.md)).
2. Deploy migrations: `npm run prisma:migrate -w backend`.
   - Empty Fabric tables: everything applies, done.
   - Otherwise `20261006000001_legacy_exports` applies and `20261006000002_retire_fabric`
     fails with `Fabric data (N rows) is not exported`. Nothing was dropped (the failed
     migration ran in one transaction).
3. Export: `npm run legacy:export-fabric -w backend` (needs `MIGRATION_DATABASE_URL`).
   It writes `archive/legacy-data/fabric-<date>/` — `fabric_pending_queue.csv`,
   `fabric-anchors.csv`, `fabric-identities.csv`, `manifest.json` — and records the row
   count in `legacy_exports`. Use `-- --out <dir>` to write elsewhere.
4. Mark the failed attempt rolled back, then deploy again:
   `node backend/scripts/prisma-owner.mjs migrate resolve --rolled-back 20261006000002_retire_fabric`
   then `npm run prisma:migrate -w backend`. The migration checks that the recorded count
   still matches; if rows were added in between, export again.
5. Regenerate the client where it is cached (dev API container:
   `docker exec medivault-api-1 sh -c 'cd /repo/backend && npx prisma generate'`) and
   restart api + worker.

## Keeping the export

The CSVs can carry patient identifiers in the queued arguments. They are git-ignored:
store them with that environment's backups and delete them on the same schedule. The
committed `manifest.json` (counts + SHA-256) proves what was exported.

## Developer machines

The old network left generated certificates, private keys and ledger data in `fabric/`
(git-ignored since this change). Stop any Fabric containers and delete the folder. The
`FABRIC_*` lines in `backend/.env` are no longer read and can be removed.
