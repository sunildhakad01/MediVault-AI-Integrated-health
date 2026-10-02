# Progress — current: Phase 1, Task 1.1 ▶

| Phase | Status | Gate evidence |
|---|---|---|
| 0 Recon & containment | ✅ 2026-10-02 | [phase0-gate.md](../validation/reports/phase0-gate.md) |
| 1 Toolchain, workspaces, upgrades, CI | ⏳ | — |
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

## Phase 0 tasks
- [x] 0.1 Baseline — [docs/audit/BASELINE.md](../audit/BASELINE.md), route diff, N-01…N-11
- [x] 0.2 Tracking files — PROGRESS, FINDINGS, DECISIONS, AGENTS.md, CLAUDE.md
- [x] 0.3 Containment — B-01, B-02, B-03 (stop-gap), B-08, B-09, B-10, B-11, gitignore, gitleaks hook, purge/rotation docs, intrusion check
- [x] 0.4 Branch `release/trl4` (default `main@a904ad9`; base `16aa0c5`)

## Phase 1 tasks
- [ ] 1.1 Root npm workspaces, `.nvmrc`, tsconfig.base, ESLint/Prettier/knip/commitlint/Husky ▶
- [ ] 1.2 Upgrades in order: Node 24 → Prisma 6 → Express 5 → PG 17 → Valkey 8 → Next 15/React 19 → Vitest
- [ ] 1.3 `platform/config` zod env schema + `npm run env:example`
- [ ] 1.4 Compose split (base/dev/prod/observability/test), healthchecks, embedding service (D-9)
- [ ] 1.5 Doc generators `npm run docs:gen` / `docs:check`
- [ ] 1.6 CI skeleton `.github/workflows/ci.yml`
- [ ] 1.7 `verify:quick` / `verify:full`

## Next session starts with
Read AGENTS.md, this file, brief §6 Phase 1. Run `cd backend && npx jest` (expect 44/44).
Start 1.1 — create root `package.json` workspaces without moving folders.

## Blockers needing a human
- Rotate every credential in [secrets-rotation.md](../runbooks/secrets-rotation.md) (Pinata first) — §4.1
- Run [purge-history.md](../../scripts/security/purge-history.md) after rotation — §4.2
- Review Pinata activity logs + any internet exposure of past deployments — §4.3
