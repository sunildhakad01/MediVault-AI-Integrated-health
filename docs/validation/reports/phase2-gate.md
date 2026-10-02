# Phase 2 — Data foundation — gate report
Date 2026-10-02 · branch `release/trl4` · commits `1dbd041` … (see `git log`)

## Closed findings
| ID | Evidence |
|---|---|
| B-12 | [restore drill](restore-drill-2026-10-02.md): RTO 15 s, committed marker present, checksums identical on 12 tables |
| B-13 | integration › empty DB migrated from history = `schema.prisma` (no drift); CI bans `prisma db push` |
| B-23 | migration 6 + CHECKs; integration › money columns reject negatives; unit `zoned-paise.test.ts` |
| B-24 | migration 7; integration › deleting a doctor with history is refused |
| B-33 | [EXPLAIN plans](raw/phase2-explain.txt): 12 hot queries index-backed, 0.02–2.4 ms on 10k patients / 100k appointments |
| DB-1, DB-2, DB-5, DB-7, DB-8 | migrations 5, 8, 4, 6, 1 + integration tests (see FINDINGS) |
| N-15 … N-18 | see FINDINGS |

Progressed: B-04, B-05, B-21, B-30, B-31, B-39, DB-4, DB-6, RT-1 (database layer done; application wiring in Phases 3–5).

## What changed
- 15 forward-only migrations (`backend/prisma/migrations/20261002*`), each with `-- rollback:`; rehearsed on a clone before the dev DB
- `data_quality_issues` + `scripts/db/quarantine-report.sql`: 23 dev rows had no derivable hospital → explicit quarantine tenant, logged
- Roles `mv_owner`, `mv_app`, `mv_audit_sealer`, `mv_ai_ro`, `mv_backup`, `mv_readonly_reporting`; per-role timeouts; logins from `MV_*_PASSWORD`
- FORCEd RLS on tenant, patient and audit tables; `platform/db/rls.ts` `$withContext`; `platform/db/system.ts` (worker-only, lint-enforced)
- `platform/time/zoned.ts`, `platform/money/paise.ts`; TEMPORARY `platform/db/legacyCompat.ts`; legacy routes adapted
- pgBackRest (custom Postgres image), single-instance scheduler, SeaweedFS S3 lab repository, `scripts/dr/*`, runbook
- `seed:dev` (2 hospitals, 10 staff, 12 clinicians, 20 patients, consents) and `seed:load` (10k/100k + invoices, notifications, audit, OTP, beds)

## Gate commands and results
| Gate item | Command | Result |
|---|---|---|
| `migrate deploy` on an empty DB reproduces the schema | `npm run test:integration -w backend` | ✅ (Testcontainers PG 17) |
| `migrate diff` shows no drift | same suite + `prisma migrate diff --from-migrations … --to-schema-datamodel` | ✅ empty |
| RLS: hospital A context returns zero rows of B, even by id | integration › tenant A never sees B | ✅ (Prisma, by-id, raw SQL) |
| `mv_app` `DELETE FROM consent_grants` fails | integration › mv_app cannot DELETE protected tables | ✅ permission denied |
| `UPDATE` on `access_audit` fails | integration › mv_app cannot UPDATE audit rows; owner tamper rejected by trigger | ✅ |
| Restore drill RTO ≤ 30 min | `bash scripts/dr/restore-drill.sh` | ✅ 15 s |
| EXPLAIN shows index scans for every hot query | `psql -f scripts/db/explain-hot-queries.sql` on `medivault_load` | ✅ 12/12 |
| Application still works on the migrated schema | `node backend/scripts/e2e-smoke.js …` | ✅ 19/19 |
| Repo verification | `npm run verify:full`; `npm run test:integration -w backend` | ✅ 62 unit + 17 integration |

## Deliberately not done (with reason and where it is tracked)
- API still connects as the bootstrap superuser: legacy routes don't open `$withContext` transactions yet; switch to `mv_app` is a Phase 4 exit criterion (DECISIONS, PROGRESS)
- `User.role` duplicate kept until the Phase 3 role model (DECISIONS)
- `legacyCompat` read adapter remains until Phase 5 output schemas
- pgBackRest runs as the bootstrap superuser; dedicated `mv_backup` login is Phase 12 hardening (runbook)
- Monthly archive (repo2) shares the lab bucket; production uses a separate India-region bucket (human, §4.9)

## New risks / new findings
N-15 (legacy superuser role, fixed), N-16 (invoices never created, fixed), N-17 (claims/pharmacy cross-tenant, fixed), N-18 (consultation note ownership, fixed).
Lab S3 is SeaweedFS because MinIO images are no longer distributed (DECISIONS).

## Docs updated
docs/modules/platform-db.md, docs/runbooks/backup-restore.md, docs/DECISIONS.md, docs/status/*, docs/generated/* (regenerated)

## Next phase starts with
Phase 3.1 — single role enum and server-side sessions (`auth_sessions` table exists).
