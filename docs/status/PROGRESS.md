# Progress — current: Phase 2, Task 2.1 ▶

| Phase | Status | Gate evidence |
|---|---|---|
| 0 Recon & containment | ✅ 2026-10-02 | [phase0-gate.md](../validation/reports/phase0-gate.md) |
| 1 Toolchain, workspaces, upgrades, CI | ✅ 2026-10-02 (CI not yet run on GitHub — see blockers) | [phase1-gate.md](../validation/reports/phase1-gate.md) |
| 2 Data foundation | ⏳ | — |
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
- [ ] 2.1 Baseline migration matching the live DB; `migrate resolve --applied`; ban `db push` in CI ▶
- [ ] 2.2 Schema refactor (tenancy, identity, dates, paise, Restrict/soft-delete/version, CHECKs, indexes, partial uniques, drop legacy, audit tables, versioning, new platform tables)
- [ ] 2.3 Database roles (`mv_owner`, `mv_app`, `mv_ai_ro`, `mv_backup`, `mv_readonly_reporting`)
- [ ] 2.4 RLS + Prisma `SET LOCAL` extension
- [ ] 2.5 Connection pooling and timeouts
- [ ] 2.6 pgBackRest + MinIO, backup/restore-drill scripts, runbook
- [ ] 2.7 `seed:dev` and `seed:load`

## Next session starts with
Read AGENTS.md, this file, brief §6 Phase 2. `npm run verify:quick` (expect lint clean, 53 tests).
Dev stack: `docker compose -f compose.yml -f compose.dev.yml up -d`. Start 2.1.

## Blockers needing a human
- Rotate every credential in [secrets-rotation.md](../runbooks/secrets-rotation.md) (Pinata first) — §4.1
- Run [purge-history.md](../../scripts/security/purge-history.md) after rotation — §4.2
- Review Pinata activity logs + any internet exposure of past deployments — §4.3
- Push `release/trl4` to GitHub so CI runs remotely (no `gh` CLI here; the branch is local only)
