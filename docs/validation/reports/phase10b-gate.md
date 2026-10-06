# Phase 10b — Physiotherapy & Rehabilitation workspace — gate report
Date 2026-10-06 · branch `release/trl4` · commits: clinical-core physio + diagram engine model, physio DB + API, and the web commit that adds this report

The gate for each Phase 10 sub-phase is the workspace's acceptance checklist in brief §7.5, its E2E journey, its patient-portal output and its golden tests. The diagram engine (§7.0.7) starts here with the physio body chart.

## §7.5 acceptance
| Item | Result | Evidence |
|---|---|---|
| Precaution banners | ✅ | The precautions checklist (brief's hard-coded list; weight-bearing status with PWB %, region/side, until date; "None" stands alone) is required at the assessment; the signed checklist becomes the patient's current set — removed ones ended with who/when/why, never deleted (DB trigger) — and shows as a banner on every later session, in the plan builder and on the patient's plan (`physio-api.test.ts`; E2E: the follow-up session shows "Sternal precautions" from the record) |
| Exercise-conflict checks | ✅ | Each exercise carries what it loads; the precaution → load table blocks publication unless the clinician gives a reason (≥ 10 characters, stored as WARN with the version) and ignores lapsed precautions (`physio.test.ts` golden cases for every precaution type; `physio-api.test.ts`; E2E: "Wall push-up loads the upper limbs (sternal precautions)" blocks, then kept with a reason) |
| Red-flag publish block | ✅ | Any positive red flag (cauda equina, cord compression, fracture, infection, malignancy, inflammatory) shows an escalation banner and blocks publication until a decision; HOLD keeps it blocked; continuing needs a rationale (`physio.test.ts`, `physio-api.test.ts` 422 PLAN_UNSAFE; E2E: blocked → decision recorded → published) |
| ROM / strength trend charts from sessions | ✅ | ROM per joint/movement/side and MMT per muscle group/side over signed sessions (latest version per encounter), pain and function measures, gait speed, PSFS average (`physio-api.test.ts`: knee flexion 80→105°, quadriceps 3+→4−; E2E: "Knee flexion (left): from … to 105°" with its trend chart, "Knee extensors (left): … → 4-") |
| Plan versioning | ✅ | Published versions immutable (trigger: only PUBLISHED → SUPERSEDED, never deleted), a reason for every version after the first, diff by exercise identity, earlier version intact (`physio-api.test.ts` incl. DB guard tests; E2E v n → v n+1, "Static quadriceps: changed") |
| Patient adherence as P4 in the clinician view | ✅ | The patient ticks today's home exercises; each save is a patient-reported observation (% done + ticked exercises of that version); the clinician's progress shows it labelled patient-reported next to the clinician's own estimate (`physio-api.test.ts`; E2E: patient ticks 1 of 2 → 50 % stored as P4 → clinician sees "(patient-reported)") |
| Golden tests | ✅ | `calc/**` 100 % branches (gait speed, LSI, TUG/Berg flags unchanged); computed gait speed and grip LSI on the form; rows validation (allowed-by, laterality, exclusive none, PWB %), diagram validation and serial comparison, plan validation/diff, safety table — clinical-core 119/119 (`physio.test.ts` 17) |
| Diagram engine (body chart) | ✅ | Original vector artwork with named hit regions; front/back sides mirrored correctly; laterality invariant; structured annotations with coordinates sealed in the version; SNOMED binding slots null until the importer; keyboard path and findings listed in words (`physio-controls.test.tsx`; E2E adds "Knee (left)" from the keyboard path) |
| Patient-portal output | ✅ | `/patient/exercise-plan` (en/hi): precautions, goals, home exercises with dose (translated units) and instructions, today's ticks, adherence trend, next visit; exercise plan PDF in Records (home programme, supervised work, modalities, advice, safety note) rendered by the worker for every version |
| Accessibility | ✅ | axe 0 serious/critical on intake, precautions and flags, body chart, examination, plan builder (blocked), session, progress and the patient's plan; crawl now includes `/patient/exercise-plan/`, `/patient/diet-plan/`, `/doctor/practice/` |

## Other evidence
| Command | Result |
|---|---|
| `npm run lint`, typecheck, unit tests | ✅ lint 0; API 73, web 57 (incl. `physio-controls.test.tsx` 4), clinical-core 119 |
| `npm run test:integration -w backend` | ✅ 182/182 in one run ([raw/integration-phase10b-2026-10-06.txt](raw/integration-phase10b-2026-10-06.txt)); new `physio-api.test.ts` (9); migration history matches the schema; the adversarial matrix covers every physio route (`rehab_plan` tenant fixture) |
| `NEXT_DIST_DIR=.next-build npm run bundle:budget` | ✅ 75 routes ≤ 250 kB; encounter screen 242.5 kB (physio summary, plan builder and diagram load on demand; clinical-core `sideEffects: false`); `/patient/exercise-plan` 220.1 kB. [raw/bundle-budget-2026-10-06-phase10b.json](raw/bundle-budget-2026-10-06-phase10b.json) |
| `npm run test:e2e` against the production build | ✅ 32/32 in one run (13.8 min): axe crawl 71 screens 0 serious/critical, auth, clinical shell, Gate 9, Gate 10a, Gate 10b journey, solo-practice journey, doctor sign-up. [raw/e2e-prod-phase10b-2026-10-06.txt](raw/e2e-prod-phase10b-2026-10-06.txt) |

## What was built
- clinical-core: `rows` and `diagram` value types; diagram engine model + physio body chart configuration; PHYSIOTHERAPY form (intake with SMART goals, precautions, red/yellow flags, pain and body chart, posture, gait with 10MWT gait speed, ROM, MMT, grip LSI, girth, special tests, balance, exercise-test vitals, neuro screen, outcome-measure totals, session record); exercise library (68, pending review); rehab plan model, diff, home programme; safety checks
- DB: rehabilitation plans and immutable versions, hospital exercises, precautions (end-only)
- API `/api/v1/physio`: plan draft / publish / versions / diff inside the author's encounter; exercise library; progress summary; patient home programme and daily ticks; precautions synced at signing; exercise plan PDF; encounter-summary PDFs print tables and body-chart findings
- Web: generic rows grid; diagram editor with artwork; physio encounter steps with precaution / red-flag banners; Rehabilitation Plan Builder; progress card with trends; patient exercise-plan page and navigation

## Deliberately not done / deviations
- Outcome measures are totals; item-level administration (and item text) arrives with the instrument registry (10c). ODI/NDI/DASH/WOMAC/SF-36/EQ-5D/FIM stay disabled (§8.3).
- No dermatome overlay on the body chart (needs clinically reviewed artwork); dermatomes are recorded in the neuro screen. Line/measure and region-value-grid annotation kinds arrive with dermatology/dentistry.
- Special tests are recorded with a free-text name per region (the Build Spec test list is not in the brief).
- Exercise illustrations are not provided (text instructions only, as the brief allows). The exercise library and the precaution → load table await clinical review.
- `PhysioAssessment`, `PhysioROM`, `PhysioStrength` … are stored as sealed version sections (structured rows) rather than separate tables; trends are read from the signed sections.
- Vitals during exercise use the shared pulse/BP fields and local SpO₂/RPE codes until LOINC codes are confirmed.
- The exercise-plan PDF is English; the patient page is en/hi (draft Hindi).
