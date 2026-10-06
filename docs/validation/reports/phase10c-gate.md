# Phase 10c — Clinical Psychology / Counselling workspace — gate report
Date 2026-10-06 · branch `release/trl4` · commits: clinical-core instrument registry + psychology form, psychology DB + API, and the web commit that adds this report

The gate for each Phase 10 sub-phase is the workspace's acceptance checklist in brief §7.4, its E2E journey, its patient-portal output and its golden tests.

## §7.4 acceptance
| Item | Result | Evidence |
|---|---|---|
| PHQ-9 / GAD-7 / DASS-21 scoring golden tests | ✅ | §8.2 scorers (Phase 9 golden tests, `calc/**` 100 % branches) wired through `scoreInstrument` with golden cases for PHQ-9 (bands, item 9), GAD-7, K10, PCL-5, AUDIT, EPDS (item 10), DASS-21 subscale sums ×2 with per-subscale bands, totals-only screeners (`psych.test.ts` 13); the browser previews with the same scorer ("Score 16 · Moderately severe · RISK ITEM POSITIVE") and the API stores the server's score |
| Item-9 escalation (cannot sign without safety plan + disposition) | ✅ | Item 9 > 0 makes risk ideation / plan / means / history / protective factors and the disposition required (obligations), shows a red banner, and the sign gate refuses with `SAFETY_PLAN_REQUIRED` until a safety plan is created or reviewed in that session (`psych-api.test.ts`; E2E: banner → refusal "Create or review the safety plan in this session before signing" → safety plan → signed) |
| Process-note isolation | ✅ | Encrypted at application level; RLS without bypass. Other clinician at the same hospital holding every consent incl. PSYCHOTHERAPY_NOTES: 404 / empty list; hospital admin, platform admin, nurse, patient: 403; the worker's (bypass) connection: 0 rows; `mv_ai_ro` and `mv_readonly_reporting`: no SELECT privilege; signed record, encounter sections, version view and timeline: absent; supervision only while the author's grant is active; locked at signing (DB trigger) (`psych-api.test.ts`; E2E: ciphertext only at rest, absent from the client's page) |
| RCI calculation | ✅ | `rci` golden test (SD 5, r 0.84: (8 − 18)/√(2·2²) = −3.536); outcomes summary reports reliable improvement (16 → 8, RCI −2.83) once a reviewer records SD and reliability with a source (`psych-api.test.ts`) |
| Licensed instruments not renderable | ✅ | Registry seeded from §8.3 (82 instruments, 47 enabled); administering a disabled / licensed instrument → 403 `INSTRUMENT_NOT_ENABLED`; only external results (numbers, no item content); enabling a licensed instrument needs a customer licence reference (409 `LICENCE_REQUIRED`), audited (`psych.test.ts`, `psych-api.test.ts`; E2E: BDI-II offered only as "licence required — external result") |
| No prescription UI for psychologists | ✅ | Psychology steps have no prescription step; the sidebar "Prescribe" shortcut shows only to prescribers (N-48); the API refuses a draft prescription (403) (`psych-api.test.ts`, E2E) |
| Patient-portal output | ✅ | `/patient/therapy` (en/hi): crisis line first (Tele-MANAS 14416, tap to call), goals and approach, homework with a check-in (P4), progress measures with reliable-change wording, safety plan by section with print, next session; never process notes or raw risk text (`psych-api.test.ts`, E2E); session summaries for the client omit risk and trauma sections and carry the crisis line; therapy plan PDF |
| E2E journey | ✅ | `e2e/psych.spec.mjs` (4) — intake → PHQ-9 by item number → risk banner → validity → risk + disposition → refused sign → safety plan → process notes → therapy plan → signed → client page |

## Other evidence
| Command | Result |
|---|---|
| `npm run lint`, typecheck, unit tests | ✅ lint 0; API 73, web 57, clinical-core 132 |
| `npm run test:integration -w backend` | ✅ 189/189 in one run ([raw/integration-phase10c-2026-10-06.txt](raw/integration-phase10c-2026-10-06.txt)); new `psych-api.test.ts` (7); no schema drift; adversarial matrix covers the psychology plan routes |
| `NEXT_DIST_DIR=.next-build npm run bundle:budget` | ✅ 76 routes ≤ 250 kB; encounter screen 236 kB (forms now load per workspace); `/patient/therapy` 226.1 kB. [raw/bundle-budget-2026-10-06-phase10c.json](raw/bundle-budget-2026-10-06-phase10c.json) |
| `npm run test:e2e` against the production build | ✅ 36/36 in one run (14.5 min): axe crawl 72 screens 0 serious/critical (incl. `/patient/therapy/`), auth, clinical shell, Gates 9, 10a, 10b, 10c, solo practice, doctor sign-up. [raw/e2e-prod-phase10c-2026-10-06.txt](raw/e2e-prod-phase10c-2026-10-06.txt) |

## What was built
- clinical-core: instrument registry seed (§8.3) and renderability rule; scoring adapter; PSYCHOLOGY form (intake, sensitive trauma section, abbreviated MSE, test-session validity, risk screen / review / assessment / disposition, formulation slots and tables, session record); deterministic risk triggers; treatment plan and safety plan models with validation and diff
- DB: registry columns (workspace, SD / reliability with source, item text) and seed; administrations (numbers only, void-only, frozen once signed); versioned treatment and safety plans; safety-plan reviews; process notes (encrypted, RLS author/supervisor only, no bypass, lock at signing); supervision grants
- API `/api/v1/psych`: registry; administrations; plans; safety-plan review; process notes and supervision; outcomes with reliable change; client view and homework check-in; risk facts in encounter obligations and the sign gate; therapy plan PDF; client-safe session summaries
- Web: psychology encounter steps, risk banner, measures panel (items by number, live score, external results, void with reason), safety-plan editor, process-notes panel, therapy-plan builder, outcomes card; client "My therapy" page; forms load per workspace

## Deliberately not done / deviations
- No instrument item wording is shipped; item text is imported by a reviewer with attribution. Until then administration uses the official form and item numbers.
- No SD / reliability norms are seeded, so reliable change shows only after a reviewer records them; Jacobson–Truax cut-offs and percentiles for scored instruments await reviewed norms.
- Genogram, ecomap, exposure hierarchy, chain analysis and life events are structured tables, not drawn diagrams yet; CBT-I sleep diary and mood diary grids, sociogram and the Assessment / Outcome report PDFs are not built in this sub-phase.
- Consent for report release (C) is not enforced yet because no report is shared outside the portal in this version.
- Intervention chips per modality are free text (no seeded clinical lists).
- Process notes need the client's PSYCHOTHERAPY_NOTES grant even for the author (strict reading of §7.4).
