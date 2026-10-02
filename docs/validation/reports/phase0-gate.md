# Phase 0 — Reconnaissance, baseline and emergency containment — gate report
Date 2026-10-02 · branch `release/trl4` · base `16aa0c5` (SHA of the gate commit is in `git log`)

## Closed findings
| ID | Evidence |
|---|---|
| B-01 | `backend/tests/phase0.containment.test.js` › B-01 (5 roles → 400); live: set-pin `userType=admin` → 400 |
| B-02 | same file › B-02 (4 cases); live: forged `x-admin-session` on `/admin/stats`, `/admin/hospitals` → 401 |
| B-09 | `lib/devAuthStore.js` + legacy `MediVault-main/server.js` deleted; no `DEV_JWT_SECRET` reader remains |
| B-10 | › B-09/B-10 (missing, known-weak, DB password, `server.js` exits 1 with `JWT_SECRET: missing`) |
| B-11 / D-10 | › B-11 test (OTP absent from stdout + logger); live: OTP delivered to Mailpit, 0 occurrences in API logs |
| N-01, N-03, N-06, N-07, N-08, N-10, N-11 | see [FINDINGS](../../status/FINDINGS.md) |

Partially contained (tracked IN_PROGRESS): B-03, B-05, B-08, B-13, B-18, B-25, DB-4, N-02, N-04, N-05.

## What changed
- `backend/src/validators/auth.validator.js`, `services/auth.service.js`, `controllers/auth.controller.js` — set-pin creates patients only; 4 OTP `console.log`s removed
- `backend/src/services/notification.service.js`, `services/email.service.js`, `config/email.js` — no message bodies or full recipients in logs; dev SMS → Mailpit; SMTP auth optional; 10 s timeouts
- `backend/src/routes/admin.routes.js`, `announcement.routes.js` — header backdoor removed; actor = token user; `/stats` authenticated; temp PIN out of notifications table
- `backend/src/middlewares/hospitalScope.middleware.js` (new) + hospital/bed/staff routes — DB-resolved tenant membership, 404 for outsiders, pending hospitals confined
- `backend/src/routes/config.routes.js`, `invoice.routes.js` — mutations, `/system`, `/admin/revenue` need platform admin
- `backend/src/routes/doctor.routes.js`, `patient.routes.js` — profile creation bound to the token user
- `backend/src/config/secrets.js` (new), `utils/jwt.util.js`, `server.js` — no fallback secret; boot refuses missing/weak secrets; HS256 pinned on verify
- `backend/src/services/fileUpload.service.js` + callers — IPFS uploads disabled → 503 `UPLOAD_UNAVAILABLE`
- `MediVault-main/utils/ipfs.js` deleted → `utils/legacyGateway.js` (read-only, no credential); upload UIs show notice
- `MediVault-main/ai_vaidya/api/backend_auth.js` (new) — AI-Vaidya + admin-analytics verify tokens via the API
- deleted: `MediVault-main/server.js`, `lib/{devAuthStore,devDataStore,pgDataStore,migrations,db}.js`, `MediVault-main/docker-compose.yml`, `backend/seed-admin.js`, `backend/scripts/seed-admin.js` (Sequelize), `backend/testport.js`; 8 Fabric private keys untracked
- `docker-compose.yml` — DB password from env (no default), 127.0.0.1 binds for pg/redis/api, pgAdmin + pgvector removed, Mailpit added; `.gitignore`, `.gitleaks.toml`, `.githooks/pre-commit`
- docs: BASELINE, FINDINGS, PROGRESS, DECISIONS, AGENTS.md, CLAUDE.md, runbooks/secrets-rotation, scripts/security/{purge-history.md, intrusion-check.sql}, scripts/docs/route-diff.mjs

## Gate commands and results
| Gate item | Command | Result |
|---|---|---|
| Tracking files exist | `ls docs/audit/BASELINE.md docs/status/{FINDINGS,PROGRESS}.md` | ✅ |
| Public registration as admin → 400 | `cd backend && npx jest` | ✅ 44/44 pass ([raw](raw/phase0-jest.txt)) |
| `x-admin-session` → 401 | jest + live curl | ✅ 401 ([raw](raw/phase0-live-http.txt)) |
| No Pinata public var / OTP logs | `grep -rn "NEXT_PUBLIC_PINATA\|console.log(.*[Oo][Tt][Pp]" --include=*.{js,jsx,ts,yml,json} --include=.env* --exclude-dir={node_modules,.next,docs} .` | ✅ no matches |
| Boot refused without `JWT_SECRET` | jest › `server.js refuses to boot…` | ✅ exit 1, `JWT_SECRET: missing` |
| gitleaks on working tree = 0 | `gitleaks dir` over tracked + unignored files | ✅ no leaks found ([raw](raw/phase0-gitleaks.txt)) |
| Frontend still builds | `cd MediVault-main && npx next build` | ✅ exit 0; bundle has no Pinata JWT / pinning endpoint |
| Intrusion check | `scripts/security/intrusion-check.sql` | ✅ no abuse found in dev ([report](intrusion-check-2026-10-02.md)) |

## Deliberately not done (with reason and where it is tracked)
- Credential rotation (except local dev DB), history purge, Pinata log review — human-owned §4.1–4.3, listed in PROGRESS › Blockers
- Revocation fail-open (B-27), role-in-token (B-07), refresh-as-access (F-AUTH-4) — Phase 3 replaces JWT browser auth with server sessions
- Route registry / adversarial suite for B-03/B-05 — Phase 4; the stop-gap is tested but not exhaustive
- 42 frontend calls to non-existent routes (B-41) — Phase 5; baseline in `docs/audit/route-diff-baseline.txt`
- Husky, Vitest, compose split — Phase 1

## New risks / new findings
N-01 … N-11 in [BASELINE](../../audit/BASELINE.md). Highest: N-01 (profile squatting, fixed), N-05 (keys in history, human purge).

## Docs updated
AGENTS.md, CLAUDE.md, docs/{DECISIONS.md, audit/BASELINE.md, status/*, runbooks/secrets-rotation.md, validation/reports/*}

## Next phase starts with
Phase 1.1 — root npm workspaces + toolchain configs (see PROGRESS).
