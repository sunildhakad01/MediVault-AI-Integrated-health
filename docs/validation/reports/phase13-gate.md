# Phase 13 — TRL-4 validation campaign — gate report

Date 2026-11-24 · branch `release/trl4` · SHA `532565a` · index: [TRL4_EVIDENCE](../TRL4_EVIDENCE.md) (generated, 11 of 13 met)

**Not passed.** The soak met 7 of 8 checks (2026-11-26; memory drift, N-91), and V3 fails on git history (a human-run purge). Update 2026-11-25: V12
met on a fresh client build (`NEXT_DIST_DIR=.next-build node scripts/validation/test-report.mjs`: 137 client
files clean) and V1 / V11 rerun with 68 / 68 E2E passing — the index now reads 12 of 13. Nothing below is relabelled; each gap is in STATUS.

## Closed findings
| ID | Evidence (test / report) |
|---|---|
| N-69 Valkey outage starved every hostname lookup | `v8-drills.mts` › Valkey down: other dependencies stay reachable |
| N-71 One stopped replica took the edge upstream down | `v8-drills.mts` › one API replica: no 5xx storm |
| N-72 A date formatter per row (22 % of a replica's CPU) | CPU profile 22.4 % → 2.7 %; `zoned-paise.test.ts` |
| N-73 Traces at 100 % | V7 p95 read 5–8 s → 4.7 s (short run), then the full run below |
| N-74 Audit sealing fell behind a surge (oldest unsealed 42 min) | `worker-jobs.test.ts`; V7 seal lag peak 35 s |
| N-75 E-mail registration could not finish | `e2e/patient-journey.spec.mjs` › registration |
| N-76 Modal without a dialog role; unnamed icon buttons and invoice inputs | `e2e/hospital-ops.spec.mjs` › axe |
| N-77 Teleconsult hard load sent a signed-in user to login | `e2e/teleconsult.spec.mjs` |
| N-78 Signing / amending audited as CREATE | `e2e/patient-journey.spec.mjs` › the audit shows every step |
| N-79 Toast library's styles refused by the CSP on every page | `e2e/a11y.spec.mjs` › no screen trips the Content-Security-Policy |
| N-80 Teleconsult text below AA contrast | `e2e/a11y.spec.mjs`; axe in every call state in `e2e/teleconsult.spec.mjs` |
| N-81 The E2E report would have committed the seed credentials | `scripts/validation/redact-report.mjs` (fails closed); decoded report scanned clean |

## What changed
- Journeys: `e2e/{patient-journey,hospital-ops,teleconsult,keyboard}.spec.mjs`; nurse vitals outside an encounter (`backend/src/modules/vitals/`).
- Drivers: `backend/scripts/{v6-contention,v7-opd-surge,v8-drills,v10-audit}.mts`, `load/opd-surge.mjs`, `scripts/dr/restore-drill.sh`.
- Evidence: `scripts/validation/{e2e-report,redact-report,test-report,v3-scans,evidence}.mjs` → `docs/validation/TRL4_EVIDENCE.md`.
- Runtime fixes from the drills: `backend/src/worker/jobs.ts` (`sealPending`), `backend/src/platform/time/zoned.ts`, `infra/caddy/Caddyfile` (per-replica upstreams), `UV_THREADPOOL_SIZE=16` in `backend/Dockerfile`, 5 % trace sampling.
- Web fixes from the journeys: `MediVault-main/lib/csp-nonce.js`, `pages/consult/[appointmentId].js`, `components/common/index.js` (Modal), `PatientRegistration.jsx`; encounter routes audit `SIGN` / `AMEND`.
- `compose.e2e-ai.yml`: the AI journey answered by the local stub, no provider key in the container.

## Gate commands and results
| V | Command | Result |
|---|---|---|
| V1, V11 | `npm run test:e2e` → `node scripts/validation/e2e-report.mjs` | ✅ 66 / 66 at `ac33c92` on the production web build; 0 serious / critical axe violations on 76 screens; keyboard-only sign → encounter → sign |
| V2, V4, V5 | `node scripts/validation/test-report.mjs` | ✅ at `532565a`: api-unit 106, api-integration 256, web 68, clinical-core 201 (100 % branches on calc), ai-service 118 — all pass |
| V12 | same | ❌ in the generated report: the bundle check found no client build (removed to free disk). The same check on the bundle copied from the deployed web image passed ([raw](raw/bundle-secrets-2026-11-24.txt): 134 files, 0 secrets). Needs a rerun with a build present |
| V3 | `node scripts/validation/v3-scans.mjs` | ❌ gitleaks history: 12 findings in 2 pre-programme commits (purge is human-run, §4.2) · ✅ tree 0, npm audit 0 beyond documented exceptions, Semgrep 0; ZAP 0 High / Medium and Trivy 0 critical (Gate 12) |
| V6 | `node backend/scripts/v6-contention.mts` | ✅ 5 / 5: 200 VUs on 10 slots → 10 bookings; 50 on one bed → 1; double payment → 1; replayed webhook → once; double Rx → 1 |
| V7 | `SCALE=1 RAMP=15m HOLD=20m node backend/scripts/v7-opd-surge.mts` | ✅ 1,050 VUs on 2 replicas: p95 read 653 ms, p95 write 998 ms, 0 errors of 584,828 requests, seal lag peak 35 s (hold 20 min, the brief's allowance; recorded) |
| Soak | `SOAK=1 SCALE=0.3 RAMP=5m HOLD=4h …` | ❌ 7 of 8 (2026-11-26, 4.09 h, 315 VUs): 0.000 % errors of 1,663,302, p95 read 39 / write 68 ms, seal peak 37 s, 0 restarts, p95 drift 46 → 49 ms; **memory drift failed** on worker-2 (334 → 470 MiB, ×1.41) — warm-up per Prometheus (heap flat), N-91. [report](raw/v7-soak-2026-11-25.md), [memory](raw/v7-soak-2026-11-25-memory.md). Run 1 void: host slept |
| V8 | `node backend/scripts/v8-drills.mts` | ✅ Valkey, ClamAV, LLM providers, one API replica: no 5xx storm, recovery, revoked sessions refused, uploads refused unscanned |
| V9 | `npm run restore-drill` (test stack) | ✅ RTO 576 s on 1.8 GB (target 30 min), marker present, 12 table checksums identical, chains verify on the restore |
| V10 | `node backend/scripts/v10-audit.mts` | ✅ "who opened chart X" answered; 1,562,166 access_audit rows verify; tamper detection in the adversarial suite |
| V13 | `npm run docs:check` | ✅ |

## Deliberately not done (with reason and where it is tracked)
- **Soak (30 % for 4 h).** Not possible on 2026-11-24 (C: full); run on 2026-11-26 after Docker's disk moved to E:. Run 1 was void (the host slept; the guard's wake lock was broken). Run 2 met 7 of 8 checks; the memory-drift check failed on worker warm-up (N-91, owner decision on the check).
- **V12 rerun** for the same reason: the integration suites need memory the host did not have without growing the page file — PROGRESS next session.
- **History purge** (V3): human-run after credential rotation, brief §4.1–4.2.

## New risks / new findings
- N-82: test-report labelled a failed check with npm's header line instead of the script's error, which hid why V12 failed. Fixed in `scripts/validation/test-report.mjs`; shows on the next run.
- GHSA-7589-6fvf-x4pw (`effect`, via the Prisma CLI) published during the pause: documented exception to 2027-01-31 ([exceptions](../exceptions.md)).
- The lab host itself: memory and disk on C: limit what can be run; a long run risks the database.

## Docs updated
STATUS, PROGRESS, FINDINGS, DECISIONS, CHANGELOG, `docs/validation/exceptions.md`, `osv-scanner.toml`, generated docs.

## Next phase starts with
Phase 14 hand-over: final STATUS and the programme summary ([phase14-gate](phase14-gate.md)).
