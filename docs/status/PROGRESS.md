# Progress — current: Phase 3, Task 3.1 ▶

| Phase | Status | Gate evidence |
|---|---|---|
| 0 Recon & containment | ✅ 2026-10-02 | [phase0-gate.md](../validation/reports/phase0-gate.md) |
| 1 Toolchain, workspaces, upgrades, CI | ✅ 2026-10-02 (CI not yet run on GitHub — see blockers) | [phase1-gate.md](../validation/reports/phase1-gate.md) |
| 2 Data foundation | ✅ 2026-10-02 | [phase2-gate.md](../validation/reports/phase2-gate.md) |
| 3 Identity, sessions, MFA | ⏳ | — |
| 4 Authz, tenancy, consent, audit | ⏳ | — |
| 5 API correctness | ⏳ | — |
| 6 Storage (remove IPFS/Fabric) | ⏳ | — |
| 7 Runtime / scaling | ⏳ | — |
| 8 Frontend foundation | ⏳ | — |
| 9 Clinical core | ⏳ | — |
| 10 Specialty workspaces (a–f) | ⏳ | — |
| 11 AI-Vaidya hardening | ⏳ | — |
| 12 Observability, edge, CI/CD | ⏳ | — |
| 13 TRL-4 validation | ⏳ | — |
| 14 Docs & hand-over | ⏳ | — |

## Phase 1 tasks
- [x] 1.1 Root npm workspaces, `.nvmrc`, tsconfig.base, ESLint (+ suppression ratchet), Prettier, knip, commitlint, Husky
- [x] 1.2 Upgrades: Node 24 → Prisma 6 → Express 5 → PG 17 → Valkey 8 → Next 15 / React 19 → Vitest
- [x] 1.3 `platform/config` zod env schema, `*_FILE` secrets, `npm run env:example`
- [x] 1.4 Compose split (base/dev/prod/gpu + retired Fabric), healthchecks, embedding service (`--profile ai`)
- [x] 1.5 `npm run docs:gen` / `docs:check`; permission matrix as data
- [x] 1.6 CI `.github/workflows/ci.yml`
- [x] 1.7 `verify:quick` / `verify:full`

## Phase 2 tasks
- [x] 2.1 Baseline: migration history reproduces the schema (integration test); `db push` banned in CI
- [x] 2.2 Schema refactor — 15 migrations (tenancy, identity, dates, paise, integrity, constraints, indexes, audit, versioning, platform tables)
- [x] 2.3 Database roles + login tooling
- [x] 2.4 RLS + `$withContext` extension + worker-only system context
- [x] 2.5 Per-role timeouts, connection budget (`docs/modules/platform-db.md`)
- [x] 2.6 pgBackRest + S3 repository, restore drill PASS (RTO 15 s)
- [x] 2.7 `seed:dev`, `seed:load`, EXPLAIN plans

## Phase 3 tasks
- [ ] 3.1 Single `role` enum (§8.1, 10 roles) replacing `userType` + `User.role`; data migration ▶
- [ ] 3.2 Opaque server sessions (`__Host-mv_sid`, Postgres + Valkey read-through, no fail-open), CSRF double-submit
- [ ] 3.3 argon2id passwords for staff (breached-list check), 6-digit patient PINs, bcrypt → argon2 rehash
- [ ] 3.4 TOTP MFA (mandatory admins/doctors), recovery codes, step-up re-auth
- [ ] 3.5 Timeouts (staff 5 min lock / 15 min idle / 12 h; patients 30 min / 7 d), rotation, revoke-all
- [ ] 3.6 Login rate limits + lockout, LoginHistory/device rows, `admin:bootstrap` CLI, staff invites
- [ ] 3.7 Web: AuthContext on `/auth/me`, nothing in web storage, idle-lock overlay, re-auth modal

## Carried into Phase 4 exit criteria
- API `DATABASE_URL` switches from the bootstrap superuser to `mv_app`; every route runs in `$withContext`

## Next session starts with
Read AGENTS.md, this file, brief §6 Phase 3. `npm run verify:quick` (62 tests) and
`npm run test:integration -w backend` (17). Start 3.1.

## Blockers needing a human
- Rotate every credential in [secrets-rotation.md](../runbooks/secrets-rotation.md) (Pinata first) — §4.1
- Run [purge-history.md](../../scripts/security/purge-history.md) after rotation — §4.2
- Review Pinata activity logs + any internet exposure of past deployments — §4.3
- Push `release/trl4` to GitHub so CI runs remotely (no `gh` CLI here; the branch is local only)
