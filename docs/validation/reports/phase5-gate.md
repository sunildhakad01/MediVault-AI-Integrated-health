# Phase 5 — API correctness: validation, errors, transactions, idempotency, concurrency, missing routes — gate report
Date 2026-10-04 · branch `release/trl4` · commits `4583075` … (see `git log`)

## Closed findings
| ID | Evidence |
|---|---|
| B-04, F-BE-1 | api-correctness › billing and payments (server-side paise totals, role-restricted settlement, signed mock/webhook, refused in production) |
| B-28 | api-correctness › a failed builder route keeps nothing it wrote; › staff and the transactional outbox |
| B-29 | api-correctness › idempotency keys; › V6 double payment / double prescription; › webhook |
| B-30 | api-correctness › booking only on a free grid slot |
| B-31, F-BE-3 | api-correctness › beds contention; › prescriptions |
| B-32 | api-correctness › concurrent dispensing never goes below zero |
| B-34 | api-correctness › rate limiting; auth-sessions › repeated failures lock the account |
| B-35 | adversarial › validation count (0 of 188); › policy({ input }) on routes outside the builder |
| B-41 | `npm run routes:diff` → 0 unmatched, run in CI |
| B-50 | api-correctness › outbox drain; › worker reminders; adversarial › break-glass |
| API-1, API-2, API-3, API-5, API-6, CL-3 | see [FINDINGS](../../status/FINDINGS.md) (test names per row) |

## Gate 5 items
| Gate item | Evidence | Result |
|---|---|---|
| 0 handlers without schema validation (script counts) | adversarial › validation count: **0 of 188**; [endpoints.md](../../generated/endpoints.md): 188 of 188 validate input, 146 through the route builder (input + output) | ✅ |
| 0 `catch {}` blocks; catch-then-success rule | ESLint `no-empty` (`allowEmptyCatch: false`) + `no-restricted-syntax`: `.catch` handlers that drop the error, and `toast.success` inside a `catch`; `npm run lint` 0 problems | ✅ |
| Contention tests V6 on a single replica | api-correctness › V6: **200 bookings on 10 slots → 10**; **50 parallel admits → 1**; double payment → 1 settlement; double prescription submit → 1 row (plus 8-way booking, 10-way admission, 6-way settlement, dispensing and consent-revoke races in the module tests) | ✅ |
| OpenAPI diff test | `npm run docs:check` (CI) fails when `packages/contracts/openapi.json` differs from the contract generated from the registry; served at `/api/v1/openapi.json` outside production (api-correctness › OpenAPI 3.1) | ✅ |
| Phase 5 findings closed with test names | every finding assigned to Phase 5 in FINDINGS is FIXED with a test name | ✅ |

## Other evidence
| Command | Result |
|---|---|
| `npm run verify:quick` | ✅ lint 0, typecheck 0, unit 66 |
| `npm run test:integration -w backend` | ✅ 94 (api-correctness 54, adversarial 13 — 188 routes = 188 mounted + 2 app-level, anonymous → 401 on 162, wrong role → 403 on 1030 checks, tenant swap → 404 on 41) |
| `npm run routes:diff` | ✅ backend 188, frontend calls 185, unmatched 0 |
| `npm run knip`, `npm run docs:check` | ✅ |
| `node backend/scripts/e2e-smoke.js …` (live dev stack, v1 paths) | ✅ 21/21 |
| `node backend/scripts/e2e-seed.js && npm run test:e2e` | ✅ 4/4 (Chromium) |

## Known limits (tracked)
- Operational boards (reception appointments, ward beds with admission reason, pharmacy ledger) are
  tenant-scoped, not filtered per patient consent; clinical-content lists are. Review with the clinical
  workspace (Phase 7).
- Record and report uploads answer 503 until the encrypted file store (Phase 6); encounters (and their
  idempotency keys) arrive in Phase 7.
- The retired Fabric queue still runs in the worker until its data is exported (Phase 6).
- The auth flow keeps its own throttles (per IP and per identifier) instead of the generic `auth`/`otp` tiers.
- The dev API container keeps `node_modules` in a volume: after a schema change run
  `docker exec medivault-api-1 sh -c 'cd /repo/backend && npx prisma generate'` and restart api + worker.
