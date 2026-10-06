# Phase 10a — Nutrition & Dietetics workspace — gate report
Date 2026-10-06 · branch `release/trl4` · commits: clinical-core nutrition + workspace routing, versioned diet plans (DB), diet plan API + Hindi PDF, and the UI commit that adds this report

The gate for each Phase 10 sub-phase is the workspace's acceptance checklist in brief §7.1, its E2E journey, its patient-portal output and its golden tests.

## §7.1 acceptance
| Item | Result | Evidence |
|---|---|---|
| Golden tests for every calc | ✅ | `packages/clinical-core` 102/102; `calc/**` 100 % branches (threshold enforced). Nutrition: waist risk, WHR, BMR (Mifflin-St Jeor), TDEE, IBW (Devine), adjusted BW, protein target, fluid adult/paeds, weight change % (GLIM flag), macro grams, per-capita oil, projected weekly change; the NUTRITION form's computed values checked against hand-worked §8.2 formulas (`nutrition.test.ts`) |
| BMI band uses Indian cut-offs | ✅ | `bmi_band_in` golden tests (< 18, < 23, < 25, ≥ 25); labelled on screen "Asian-Indian cut-offs: overweight ≥ 23, obesity ≥ 25" (E2E: 82 kg / 165 cm → 30.1 kg/m², obese, label visible) |
| Plan versioning keeps v1 intact after v2 | ✅ | trigger: a published version changes only to SUPERSEDED, never deleted, a later version needs a reason (`nutrition-db.test.ts`); API v1 → v2 with reason, v1 content unchanged, per-target diff (`nutrition-api.test.ts`); E2E publishes v n and v n+1, checks v n intact in the DB and the diff "energyKcal: changed (1300 → 1400)" on screen |
| Unsafe-goal and floor guards | ✅ | `checkPlan` golden tests (goal below BMI 18.5, floors 1,200 / 1,500 unless a supervised-programme reason, deficit ≤ 1,000, no deficit < 18 y, weekly loss flag); enforced at publication (API 422 PLAN_UNSAFE); E2E: goal 45 kg at 165 cm refused with "minimum 50.4 kg" |
| Positive-screen lockout | ✅ | SCOFF is not enabled (§8.3); the clinician eating-concern checklist triggers the lockout: no decision → blocked, REFER → blocked, CONTINUE needs a rationale (`nutrition.test.ts`, `nutrition-api.test.ts`); E2E: publish disabled with the lockout message until the decision is recorded |
| Hindi PDF renders Devanagari correctly | ✅ | Noto Sans Devanagari embedded and shaped per script run; visual check of conjuncts and vowel signs: [raw/hindi-pdf-sample-2026-10-06.pdf](raw/hindi-pdf-sample-2026-10-06.pdf) (synthetic content); E2E downloads the patient's Hindi plan PDF through their session and finds the embedded Devanagari font. Limitation: the PDF text layer stores vowel signs in visual order (copy-paste) |
| E2E journey | ✅ | `e2e/nutrition.spec.mjs` 5/5: dietitian → NUTRITION workspace → intake (24-h recall, Jain pattern, activity) → anthropometry (BMI band, WHR) → screening concern → analysis (TDEE) → plan guards and lockout → publish → change with reason → sign (step-up route) → plan PDFs rendered → patient sees the plan and logs weight. Log: [raw/e2e-nutrition-2026-10-06.txt](raw/e2e-nutrition-2026-10-06.txt) |
| Patient-portal output | ✅ | `/patient/diet-plan` (en/hi): meal schedule in household units with alternatives, targets, instructions, weight trend (patient-reported points marked), weight/adherence log stored as P4 and shown to clinicians as patient-reported; the plan PDF in Records |
| Accessibility | ✅ | axe 0 serious/critical on intake, anthropometry, analysis, plan builder (with findings), signed screen and the patient's plan page |

## Other evidence
| Command | Result |
|---|---|
| `npm run verify:quick` | ✅ lint 0, typecheck 0, unit 69 (API) + 53 (web) + 102 (clinical-core) |
| `npm run test:integration -w backend` | ✅ 165/166 in the full run — the one failure was the test container refusing connections ("Can't reach database server", Docker under memory pressure); that file re-run alone: 54/54. New suites: `nutrition-db.test.ts` (7), `nutrition-api.test.ts` (7); the adversarial matrix covers every nutrition route |
| `NEXT_DIST_DIR=.next-build npm run bundle:budget` | ✅ 71 routes ≤ 250 kB; encounter screen 232.8 kB (builders load on demand); `/patient/diet-plan` 214.3 kB. [raw/bundle-budget-2026-10-06-phase10a.json](raw/bundle-budget-2026-10-06-phase10a.json) |
| `npm run test:e2e` against the production build | ✅ 21/21 in one run (15.7 min): axe crawl 66 screens 0 serious/critical, auth, clinical shell, Gate 9 journey, Gate 10a journey. [raw/e2e-prod-phase10a-2026-10-06.txt](raw/e2e-prod-phase10a-2026-10-06.txt) |

## What was built
- clinical-core: NUTRITION form (intake, 24-h recall, anthropometry, dietary history, Indian dietary pattern, lifestyle, screening, computed analysis); computed values shared by browser and API and stored with calculator, version and inputs; diet plan content model and diff; safety guards; specialty → workspace map
- DB: diet plans, immutable published versions, templates; patient-reported observation insert policy
- API `/api/v1/nutrition`: plan draft / publish / versions / diff / templates inside the author's encounter; nutrition summary; the patient's plan and log
- Worker: Diet plan PDF (en/hi, household measures, Devanagari font)
- Web: field renderer (chips, segmented, tri-state, recall), per-workspace encounter steps, Diet Plan Builder, nutrition summary card, patient diet-plan page and navigation

## Deliberately not done / deviations
- Recall, food frequency, lifestyle and screening are stored as sealed version sections (not separate tables); food frequency is a summary text, not a structured grid.
- NRS-2002 and IDRS are recorded as scores; item-level instrument administration arrives with the instrument registry work (10c). GLIM records the stage chosen by the clinician.
- Paediatric growth references are not shown (they need reference data from a human-supplied source); deficit plans are disabled under 18.
- The builder takes macronutrient grams; a percentage-split helper is not on screen (`macro_grams` exists in clinical-core).
- No diet templates are seeded (clinical content); clinicians save their own.
- Hindi strings are a draft awaiting a translator (§4.8).

## Docs updated
PROGRESS, DECISIONS, STATUS, generated docs (endpoints, schema, permissions, contract).
