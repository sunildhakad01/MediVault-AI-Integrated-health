# Physiotherapy & Rehabilitation

Fields: [fields-physiotherapy](../generated/fields-physiotherapy.md) · API: [physio](../modules/physio.md) · evidence: [phase 10b](../validation/reports/phase10b-gate.md).

## Calculators (`calc/physiotherapy.ts`)
Gait speed (`calc:gait_speed`), limb symmetry index (`calc:lsi_pct`), TUG and Berg flags. Trends for ROM, MMT, pain and function come from signed sessions.

## Safety rules
| Rule | Enforced | Test |
|---|---|---|
| Any positive red flag (cauda equina, cord compression, fracture, infection, malignancy, inflammatory) blocks publishing until a decision; HOLD stays blocked; continuing needs a rationale | 422 `PLAN_UNSAFE` | `physio.test.ts`, `physio-api.test.ts`, `e2e/physio.spec.mjs` |
| Precautions carry to every session; ended ones keep who / when / why, never deleted | DB trigger | same |
| Exercise conflicting with a precaution blocks publishing unless a reason (≥ 10 characters) is stored | publish | same |
| Laterality invariant on the body chart | `clinical-core` diagram validation | `physio-controls.test.tsx` |

## Documents produced
Exercise plan PDF (English) in Records. Patient page `/patient/exercise-plan` (en / hi): precautions, home exercises, today's ticks as patient-reported adherence.

## Known gaps
- ODI, NDI, DASH, WOMAC, SF-36, EQ-5D and FIM stay disabled (§8.3); outcome measures are totals.
- No dermatome overlay (needs reviewed artwork); no exercise illustrations. The exercise library and precaution → load table await clinical review.
