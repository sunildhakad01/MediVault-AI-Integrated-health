# Module: platform/db — data foundation

## Purpose
PostgreSQL 17 is the single source of truth. This module owns the Prisma client, the
row-level-security (RLS) request context, the maintenance bypass, and the temporary
legacy read adapter.

## Files
| Path | Role |
|---|---|
| `backend/prisma/schema.prisma` | Generated from the migrated DB (`prisma db pull`); never edited ahead of a migration |
| `backend/prisma/migrations/*` | Forward-only SQL, each with a `-- rollback:` note; `prisma db push` is banned in CI |
| `backend/src/config/prisma.js` | Shared client = base + `legacyCompat` + `rlsExtension` |
| `backend/src/platform/db/rls.ts` | `$withContext(ctx, fn)` — one transaction per request with `SET LOCAL` RLS settings |
| `backend/src/platform/db/system.ts` | `withSystemContext(client, reason, fn)` — `app.bypass = 'on'`; worker only (lint-enforced) |
| `backend/src/platform/db/legacyCompat.ts` | TEMPORARY computed JSON fields for the current web app; delete in Phase 5 |
| `backend/tests/integration/*` | Testcontainers PostgreSQL 17 suite run as `mv_app` (`npm run test:integration -w backend`) |
| `scripts/db/set-role-passwords.sh`, `infra/postgres/init/02-roles.sh` | Enable role logins from `MV_*_PASSWORD` |
| `scripts/db/quarantine-report.sql` | Rows migrations could not attribute or convert |

## Roles
| Role | Use | Notable limits |
|---|---|---|
| `mv_owner` | `prisma migrate deploy` | owns every object; subject to FORCE RLS like everyone else |
| `mv_app` | API + worker runtime | no DDL; DELETE only on operational tables; INSERT+SELECT on append-only tables; 10 s statements, 5 s lock wait, 30 s idle-in-transaction |
| `mv_audit_sealer` | `audit.seal` job | UPDATE of `prevHash/rowHash/sealedAt` only |
| `mv_ai_ro` | AI text-to-SQL | schema `aikosh` only, read-only, 3 s |
| `mv_backup` | pgBackRest | replication + backup functions |
| `mv_readonly_reporting` | reporting | non-PHI reference tables, read-only |

## RLS settings (set per request transaction)
`app.hospital_id` (tenant) · `app.patient_id` (actor is the patient) ·
`app.authorized_patient_id` (policy engine granted access after consent / break-glass) ·
`app.user_id`, `app.role` (audit context) · `app.bypass` (maintenance only).
No context ⇒ protected tables return no rows. Data migrations run `SET LOCAL app.bypass = 'on'`.

## Connection budget (`max_connections = 150`)
| Consumer | Instances | Prisma `connection_limit` | Total |
|---|---|---|---|
| API | 2 | 25 | 50 |
| Worker | 2 | 10 | 20 |
| AI-Vaidya (`mv_ai_ro` + app) | 1 | 10 | 10 |
| pgBackRest, migrations, admin sessions | — | — | 15 |
| Headroom (replicas scale-out, maintenance) | — | — | 55 |

Set `connection_limit` in each service's `DATABASE_URL` (`?connection_limit=25&pool_timeout=10`).
Raising replicas means re-doing this table before changing `max_connections`.

## Invariants
- Runtime never uses a superuser. **Exception until Phase 4:** the dev stack still runs the API as the
  bootstrap superuser because legacy routes do not yet open `$withContext` transactions; switching
  `DATABASE_URL` to `mv_app` is a Phase 4 exit criterion.
- Money is integer paise; instants are `timestamptz`; clinic-local dates are `date`.
- Clinical, consent, financial and audit rows are never deleted (`RESTRICT`, grants, triggers).

## Known gaps
Runtime still on the superuser (above); `legacyCompat` still active; `User.role` duplicate column
remains until the Phase 3 role model.
