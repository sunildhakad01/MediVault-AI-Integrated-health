# Legacy documents (public IPFS gateway) — export, re-link, retire

Before Phase 6, record and lab-report files were put on a public IPFS gateway (Pinata) and
the database kept only pointers. The code no longer reads them (brief §3.2). Each database
still holds the pointers until migration `20261007000003_retire_ipfs` drops them; it refuses
to run while pointers exist without a recorded export.

## Steps (per environment, owner connection)

1. Back up the database ([backup-restore.md](backup-restore.md)).
2. `npm run prisma:migrate -w backend`. With no pointers everything applies. Otherwise
   `20261007000002_legacy_document_flags` applies and `20261007000003_retire_ipfs` fails
   with `Legacy document pointers (N rows) are not exported` (nothing dropped).
3. Export — choose one:
   - **Export only:** `npm run legacy:export-ipfs -w backend`. Every pointer goes to
     `archive/legacy-data/ipfs-<date>/` and the records will show "Original document is
     being migrated — contact the clinic".
   - **Export and re-link** (only with a *rotated* gateway token a human provides; the old
     keys are compromised): set `LEGACY_IPFS_TOKEN` (and `LEGACY_IPFS_GATEWAY` if not the
     default), make sure ClamAV is reachable (`CLAMAV_HOST`), then
     `npm run legacy:export-ipfs -w backend -- --relink`. Each object is downloaded, its
     SHA-256 checked where one was stored, scanned, cleaned (images) and encrypted into the
     file store, and linked to its record. `ipfs-migration-<date>.csv` lists every outcome;
     failures stay flagged. Re-running is safe (linked records are skipped).
4. `node backend/scripts/prisma-owner.mjs migrate resolve --rolled-back 20261007000003_retire_ipfs`,
   then `npm run prisma:migrate -w backend`. The count is checked again.
5. Regenerate the Prisma client where it is cached and restart api + worker (dev:
   `docker exec medivault-api-1 sh -c 'cd /repo/backend && npx prisma generate'`).

## Afterwards

- Keep the CSVs with that environment's backups (they hold identifiers; git ignores them).
- A human unpins the objects and closes the gateway account (brief §4), after reviewing its
  activity logs ([secrets-rotation.md](secrets-rotation.md)).
- Re-linking is possible later only from the exported CIDs plus a working token — do not
  delete the CSVs until every flagged record is resolved.
