# Baseline — 2026-10-02 (Phase 0.1)

Verified against code and the running dev stack, not against any status doc.
Status reflects the tree **before** Phase 0 containment unless marked "→ Phase 0".
Per-finding tracking lives in [docs/status/FINDINGS.md](../status/FINDINGS.md).

## Repository state

| Item | Value |
|---|---|
| Default branch | `main` @ `a904ad90f769c6d864efd5742b98cd2f1693f334` (initial commit, far behind) |
| Working branch at start | `fix/full-remediation-v2` @ `97da33a`, + 163 uncommitted paths |
| Checkpoint | `16aa0c5` — uncommitted session-5 work committed as-is |
| TRL-4 branch | `release/trl4` created from `16aa0c5` (see DECISIONS) |
| Node / Docker | Node 24.16.0, Docker 29.4.1 |

Top-level layout (depth 2, excl. `node_modules`):

```
backend/          Express 4 API (JS, 21 route modules, Prisma 5.22, 33 models, 848-line schema)
  prisma/         schema.prisma, 4 migrations (init + 3), seed.js
  src/            config, controllers, middlewares, models (dead Sequelize-era files), routes, services, utils, validators
  tests/          launch.security.test.js (13 jest tests)
MediVault-main/   Next.js 13.5 pages router + ai_vaidya/ (AI service inside Next)
  pages/api/      [...path].js proxy + ai-vaidya/{query,audit,stats,admin-analytics}
fabric/           Hyperledger Fabric network (108 MB, retired in Phase 6)
scripts/ wallet/ baseline/ diagrams/   misc; *.tar.gz chaincode packages (untracked)
```

Compose services (root `docker-compose.yml`): postgres 15, pgvector (unused), redis 7, pgadmin,
couchdb ×2, fabric-ca ×3, orderer, peer ×2, api-server, frontend. All published on 0.0.0.0;
`NODE_ENV=development`; api-server `depends_on` a Fabric peer.

## Tests at baseline

| Suite | Result |
|---|---|
| `backend: npx jest` | 13/13 pass (mocked; logic-only) |
| `backend/scripts/e2e-seed.js` + `e2e-smoke.js` | present (the audit's "missing seed" is now committed); needs live stack |
| `MediVault-main: next build` | passes with 1 pre-existing warning (`LoadingSpinner` not exported from `components/common`) |
| AI `rag:eval` | not re-run in Phase 0 |

## P0 findings — verified status

| ID | Status | Evidence (file:line at baseline) |
|---|---|---|
| B-01 | OPEN → FIXED in Phase 0 | `auth.validator.js:29` allowed admin/hospital_admin/pharmacy; `auth.service.js:121` stored client userType |
| B-02 | OPEN → FIXED in Phase 0 | `admin.routes.js:8-17` base64 header accepted; `:207,270` + `announcement.routes.js:21` forged actor ids |
| B-03 | OPEN → PARTIAL (stop-gap) | hospital (18 routes), bed (6), staff (4), config (12), announcement (2), invoice revenue, **admin `/stats`** had no `authenticate` |
| B-04 | OPEN | `invoice.routes.js:99` any authenticated user marks any invoice paid |
| B-05 | OPEN → PARTIAL (stop-gap) | no route compared actor hospital to `:hospitalId`; Phase 0 adds DB-resolved membership check |
| B-06 | OPEN | `requireConsent` mounted on 5 routes only (consent, lab ×2, records, summary); record-id routes bypass |
| B-07 | OPEN | role absent from JWT (`auth.service.js:147,227`); `admin.routes.js:112,132,146` skip check when `role` missing |
| B-08 | OPEN → PARTIAL | `utils/ipfs.js:1` read `NEXT_PUBLIC_PINATA_JWT`; 9 importers. Phase 0 removed file + env + `.next`; key rotation is human |
| B-09 | OPEN → FIXED | `lib/devAuthStore.js:281` literal fallback; whole second backend `MediVault-main/server.js` (698 lines) used it |
| B-10 | OPEN → FIXED | `jwt.util.js:4` fallback literal; no boot assertion |
| B-11 | OPEN → FIXED | `auth.service.js:65,220,258,357` + **5th leak**: `notification.service.js:40` logged SMS bodies (OTPs) |
| B-12 | OPEN | no backup tooling anywhere |
| B-13 | PARTIAL | `prisma/migrations` has init + 3; live DB also holds 28 legacy PascalCase tables owned by `medivault_user`; drift unverified |
| B-14 | OPEN | no de-identification before LLM calls (`ai_vaidya/core/llm_client.js`) |
| B-15 | OPEN | text-to-SQL scoping by prompt/regex only (`rag/structured/text_to_sql.js`) |
| B-16 | OPEN | `orchestrator.js:226-271` response + semantic cache before consent |
| B-17 | OPEN | no TLS terminator |
| B-18 | OPEN → PARTIAL | Postgres/Redis now bind 127.0.0.1, DB password from env; Redis has no password; Fabric/CouchDB ports still public |
| B-19 | OPEN | `NODE_ENV: development` for api + frontend |
| B-20 | OPEN | `utils/drugSafety.util.js` 15 pairs, string match |
| B-21 | OPEN | no access-audit table |
| B-22 / D-3 | OPEN | `ai_vaidya/blockchain/audit_logger.js:32` posts to Express (404); `pages/api/ai-vaidya/audit.js:65` in-memory array; no table |
| B-23 | OPEN | 10 `Float` columns in schema |
| B-24 | OPEN | 22 `onDelete: Cascade` |
| B-25 | OPEN → PARTIAL | new uploads now 503 (`fileUpload.service.js`); existing CIDs still public on IPFS |

## P1 / detailed findings — verified status

| ID | Status | Evidence |
|---|---|---|
| B-26 | OPEN | no idle timeout server- or client-side |
| B-27 | OPEN | `tokenBlacklist.util.js:32-34` returns `false` on Redis error (fail-open) |
| B-28 | OPEN | 1 `$transaction` in `backend/src` |
| B-29 | OPEN | no idempotency keys |
| B-30 / B-31 / B-32 | OPEN | no unique slot constraint; bed admit read-then-write; pharmacy absolute writes |
| B-33 | OPEN | 5 `@@index` in schema |
| B-34 | OPEN | limiters only in auth, contract, hospital routes; in-process store |
| B-35 | OPEN | Joi validation in 3 of 21 route modules |
| B-36 | OPEN | `node-cron` in API (`reminder.service.js:70-71`, `fabricQueue.service.js:135`); Socket.IO in-memory |
| B-37 / B-38 | OPEN | no metrics/tracing; only CI = `ai-vaidya-rag-eval.yml` |
| B-39 | OPEN | `consent.routes.js:45` `upsert` reactivates revoked row in place |
| B-40, B-42, B-43, B-49 | OPEN | frontend UX safety (not re-audited in Phase 0) |
| B-41 | OPEN (worse) | `scripts/docs/route-diff.mjs`: **42 frontend calls → no backend route** ([route-diff-baseline.txt](route-diff-baseline.txt)) |
| B-44 … B-48 | OPEN | AI hardening (Phase 11) |
| B-50 | OPEN | `admin.routes.js:225,233,281` notify by patientId / hospitalId, not `User.userId` |
| F-AUTH-4 | OPEN | `refreshToken` and access tokens share secret and shape; refresh accepted as access |
| F-AUTH-5 | PARTIAL | `/auth/verify` checks `isActive` but not the revocation list |
| D-1 | PARTIAL | commits `a85e6a4`, `6df1047` made allowlists hierarchical; not re-measured |
| D-2 | PARTIAL | `97da33a` env-driven model chain; boot probe not verified |
| D-4 | PARTIAL → Phase 0 | admin-analytics verified only devAuthStore tokens → now verifies against API |
| D-5, D-6, D-7 | OPEN | corpus HTML, cache telemetry, provenance tag |
| D-8 | OPEN | `fabric_pending_queue`: 113 `failed`, 7 `completed` |
| D-9 | OPEN | api-server `depends_on` peer; no health gate beyond postgres/redis |
| D-10 | OPEN → FIXED | same as B-11 |

## Files the audit could not see (Audit §27)

| Item | Observation |
|---|---|
| `pages/index.js` (58 KB), `pages/hospital/register.js` (55 KB) | monolithic; register uploaded hospital KYC docs **from the browser** to public IPFS with the Pinata JWT |
| `pages/hospital/resubmit/[id].js` | calls `PUT /hospital/:id/resubmit`, which had **no auth** (anyone could rewrite a rejected hospital) |
| `pages/doctor/prescribe.js`, `components/doctor/*` | rely on `localStorage mv_token`; prescribe UI opens separate page (B-42) |
| `usePortalContext()` / `hooks/useFabricAPI.js` | calls 9 non-existent `/contracts/*`, `/medicines`, `/patient/orders` routes |
| AI alternate retrieval (`rag/stores`, `rag/graph`, `rag/raptor`) | present; audience/patient filtering not verified (AI-13 stays OPEN) |

## New findings (N-xx)

| ID | Sev | Finding | Status |
|---|---|---|---|
| N-01 | P0 | `POST /doctor/register`, `POST /patient/register` anonymous and take `userId` from the body → bind a profile to any account | FIXED Phase 0 |
| N-02 | P0 | `POST /hospital/document-upload` anonymous → unauthenticated uploads to public IPFS, raw error text echoed | PARTIAL (uploads disabled, rate-limited) |
| N-03 | P0 | `MediVault-main/server.js` — a second Express backend on port 3002 with its own auth (`devAuthStore`) | FIXED (deleted) |
| N-04 | P1 | `POST /hospital/register` creates an **active** `hospital_admin` with unverified email/phone and a ≥ 4-digit PIN | PARTIAL (account confined to its pending hospital); Phase 3 invite flow |
| N-05 | P0 | 8 Fabric TLS/MSP private keys tracked in git | PARTIAL (untracked; history purge is human) |
| N-06 | P1 | `GET /hospital/:id` returned the full hospital row (admin contact, documents) to anyone | FIXED (member/admin only) |
| N-07 | P2 | `admin /stats` unauthenticated (platform counts) | FIXED |
| N-08 | P1 | Stale duplicate `MediVault-main/docker-compose.yml` with literal DB password | FIXED (deleted) |
| N-09 | P2 | `LoadingSpinner` imported from `components/common` but not exported (build warning; runtime undefined component) | OPEN (Phase 8) |
| N-10 | P1 | Email/SMS logs printed full recipient address/phone (PHI in logs) | FIXED (masked) |
| N-11 | P1 | `admin.routes.js:122` stored a new admin's temporary PIN in plaintext in the `notifications` table | FIXED (PIN only in email body; Phase 3 replaces with invite) |
