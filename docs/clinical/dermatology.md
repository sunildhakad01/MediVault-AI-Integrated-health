# Dermatology

Fields: [fields-dermatology](../generated/fields-dermatology.md) · API: [derm](../modules/derm.md) · evidence: [phase 10d](../validation/reports/phase10d-gate.md).

## Calculators (`calc/dermatology.ts`)
PASI, EASI (age from the patient), SCORAD, BSA (`calc:bsa_palm`), IHS4, SALT, NAPSI, VASI, MASI, mMASI, UAS7 from the patient's diary. An incomplete grid computes nothing; scores appear only in their diagnosis context.

## Safety rules
| Rule | Enforced | Test |
|---|---|---|
| Laterality: paired regions need a side, unpaired refuse one (map, lesions, application sites, procedures) | one rule in `clinical-core` | `derm.test.ts`, `derm-api.test.ts` |
| Tri-state never collapses: a sign without a result is a problem, never a negative | `clinical-core` | same, `e2e/derm.spec.mjs` |
| Genital region hidden by default; its photographs need explicit media consent | editor + upload | `derm-controls.test.tsx`, `derm-api.test.ts` |
| Isotretinoin needs weight, reproductive potential, pregnancy status and baseline tests; a recorded pregnancy blocks outright (not overridable) | Rx gate | `derm.test.ts`, `derm-api.test.ts` |
| Lesion identity and label are stable; delete refused by trigger | DB trigger | `derm-api.test.ts` |

## Documents produced
Dermatology Rx PDF (`derm-rx-pdf.test.ts`). Patient page `/patient/skin` (en / hi): where to apply each medicine, score trends, photographs marked for the patient, hives diary (P4).

## Known gaps
- Score grids are entered per body area, not derived from shading. Score-context ICD-10 categories await terminology review.
- No procedure note PDF, consent form or histopathology tracking; no in-app camera overlay or colour calibration.
- Rx PDF is English; Hindi on the patient page is a draft.
