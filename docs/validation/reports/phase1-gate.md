# Phase 1 — Toolchain, workspaces, version upgrades, CI skeleton — gate report
Date 2026-10-02 · branch `release/trl4` · commits `921c940` … (see `git log`)

## Closed findings
| ID | Evidence |
|---|---|
| D-9 | compose healthchecks + `depends_on: service_healthy`; API no longer waits on a Fabric peer; [compose ps](raw/phase1-compose-ps.txt) all healthy |
| N-09 | `LoadingSpinner` named export; `next build` zero warnings |
| N-12 | fabricated records / fake-success paths removed (commit `d8202b4`); catch-then-success grep = 0 |
| N-14 | missing `FiCalendar` import fixed; `react/jsx-no-undef` clean |

Progressed (IN_PROGRESS): B-18, B-19, B-38, DOC-1, DB-4 — see [FINDINGS](../../status/FINDINGS.md).

## What changed
- Root npm workspaces (`backend`, `MediVault-main`, `packages/*`), committed root lockfile, `.nvmrc` 24
- Upgrades, tests between each: Prisma 6.19 · Express 5.2 (+ multer 2) · PostgreSQL 17 (dump/restore, row counts identical on 66 tables) · Valkey 8 (password required) · Next 15.5 / React 19.3 · Jest → Vitest 5
- `backend/src/platform/config` — zod spec for every API variable, `*_FILE` secrets, boot refusal listing all problems, `npm run env:example`
- New backend code is ESM TypeScript run by Node 24 type stripping (no build step)
- Compose: `compose.yml` + `compose.dev.yml` / `compose.prod.yml` / `compose.gpu.yml`, retired `compose.fabric.yml`; root-context Dockerfiles (`node:24-bookworm-slim`, dev/prod targets, non-root prod); embedding service behind `--profile ai`
- ESLint 9 flat config with a bulk-suppression ratchet (565 legacy violations), Prettier, knip, commitlint, Husky (lint-staged + gitleaks + commitlint)
- `npm run docs:gen` (endpoints, schema, permissions, env) and `docs:check`; permission matrix §8.1 as data
- `.github/workflows/ci.yml`; `verify:quick` / `verify:full`
- Dead code removed (Sequelize models, duplicate components, wallet helpers, 9 unused dependencies); superseded docs archived

## Gate commands and results
| Gate item | Command | Result |
|---|---|---|
| All workspaces build on Node 24 | `npm run build` (local Node 24.16); `docker compose -f compose.yml -f compose.prod.yml build api web` | ✅ both prod images built ([raw](raw/phase1-prod-build.txt)); prod API image boots with `NODE_ENV=production` as user `node`, anonymous tenant route → 401 |
| CI green | `npm run verify:full` = the CI job's steps | ✅ locally ([raw](raw/phase1-verify-full.txt)); **not yet run on GitHub** — branch is local (no `gh` CLI; push needs the owner) |
| Security tests pass under Vitest | `npm test` | ✅ 53/53 (13 original + 31 Phase 0 + 9 config) |
| Dev compose all healthy, no crash loop | `docker compose -f compose.yml -f compose.dev.yml up -d` | ✅ postgres, valkey, mailpit, api, web healthy ([raw](raw/phase1-compose-ps.txt)) |
| `docs:gen` produces the generated files | `npm run docs:gen` | ✅ 4 files in `docs/generated/` |
| End-to-end security spine on the upgraded stack | `node backend/scripts/e2e-smoke.js …` | ✅ 19/19 ([raw](raw/phase1-e2e-smoke.txt)) |

## Deliberately not done (with reason and where it is tracked)
- knip export/type analysis not enforced for CommonJS (false positives) — DECISIONS; re-enabled in Phases 5 / 11
- `compose.observability.yml`, `compose.test.yml` — created with real content in Phases 12 / 7 (no placeholders)
- `next/image` adoption (22 `<img>` in the lint ratchet) — Phase 8 performance task
- Embedding service image not built in this gate (opt-in profile; CPU torch build documented in `compose.gpu.yml`)

## New risks / new findings
N-12 (fabricated data in portals, fixed), N-13 (chat/marketplace call undefined wallet functions — Phase 6), N-14 (fixed).

## Docs updated
README.md, AGENTS.md, docs/STATUS.md, docs/DECISIONS.md, docs/status/{PROGRESS,FINDINGS}.md, docs/generated/*, docs/archive/2026-10/

## Next phase starts with
Phase 2.1 — baseline migration matching the live database.
