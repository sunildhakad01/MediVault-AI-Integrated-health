# Phase 4 — Authorization, tenancy, consent, break-glass, access audit — gate report
Date 2026-10-03 · branch `release/trl4` · commits after `e61f75d` (see `git log`)

## Closed findings
| ID | Evidence |
|---|---|
| B-03 | every route declares a policy; boot refuses otherwise; 24 public routes, each justified in [endpoints.md](../../generated/endpoints.md) |
| B-05 | API runs as `mv_app` with RLS in one transaction per request; tenant resolved from the DB — adversarial › tenant swap → 404 |
| B-06, B-39 | record-level consent on `consent_grants`; history append-only — adversarial › consent lifecycle |
| B-21 | access audit in the same transaction, denials included, hash-chained — adversarial › access audit |
| B-02 (completed), CL-2, N-23 … N-28 | see FINDINGS |

## Gate 4 items
| Gate item | Evidence | Result |
|---|---|---|
| Adversarial suite 100 % with the route count printed (= registry count) | `npm run test:integration -w backend` → adversarial: **191 routes in the registry = 191 mounted** (+ `/health`); anonymous → 401 on 167 routes (24 public); wrong role → 403 on **1068** role × route checks; tenant swap → 404 on 61 routes; consent before / grant / revoke / re-grant (history kept); IDOR on `/doctor/:id/patients` and `/prescriptions/doctor/:id` → 404; mass assignment (`userId`, `role`, `hospitalId`, `status`, `professionType`, `canPrescribeMedicines`) ignored | ✅ 11/11 |
| `audit:verify` passes | `npm run audit:verify -w backend` on the dev database after the E2E spine: `access_audit: OK — 15 sealed rows verified` (admin_audit, ai_audit OK) | ✅ |
| Tamper test detects the break | adversarial › "a manual UPDATE is detected": trigger disabled as superuser, one sealed row edited → `verifyChain` reports the exact `seq` | ✅ |
| Break-glass E2E | adversarial › nurse: 403 before → too-short reason 400 → opened 201 → records 200 (audited BREAK_GLASS) → admins notified → pharmacist refused → reviewed → ended → 403 again → patient's access log shows "emergency access"; `e2e/auth.spec.mjs` › break-glass (red banner + countdown, patient page) | ✅ |
| "Who opened chart X" answers correctly | adversarial › investigation script lists the nurse (BREAK_GLASS), the doctor (CONSENT) and the refusals; dev data: `npm run audit:who-opened -w backend -- <patient>` | ✅ |

## Other evidence
| Command | Result |
|---|---|
| `npm run verify:quick` | ✅ lint 0, typecheck 0, unit 61 (incl. 20 engine decisions) |
| `npm run test:integration -w backend` | ✅ 39 (adversarial 11, two-replica auth on mv_app 11, data foundation 17) |
| `node backend/scripts/e2e-smoke.js …` (live dev stack, API on mv_app) | ✅ 21/21 |
| `npm run test:e2e` | ✅ 4/4 (Chromium) |
| Runtime role | `pg_stat_activity`: API connections `mv_app`, worker sealer `mv_audit_sealer` |

## Known limits (tracked)
- Hospital-wide clinical lists (e.g. lab order queue) are tenant-scoped, not filtered by each patient's
  consent; per-row filtering comes with the Phase 5 module rewrite.
- Cross-hospital access for a consented clinician is limited by tenant RLS on hospital-owned tables.
- Side effects (notifications, retired ledger queue) are written outside the request transaction until
  the Phase 5 outbox.
- Break-glass exclusion from the five elective specialty workspaces applies once those workspaces exist (Phase 10).
- Tail truncation of the audit table (deleting the newest sealed rows) is not detectable by the chain
  alone; periodic external anchoring of the chain head is an operations item (Phase 12).
