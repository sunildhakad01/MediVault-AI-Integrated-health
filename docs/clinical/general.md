# General encounter

Default workspace: any specialty not mapped to another opens here. Fields: [fields-general](../generated/fields-general.md) · API: [encounters](../modules/encounters.md), [prescriptions](../modules/prescriptions.md) · evidence: [phase 9](../validation/reports/phase9-gate.md).

## Flow
Review (allergies, current medicines) → Record (complaint, vitals) → Decide (coded diagnosis, plan, prescription) → Sign (step-up). A signed encounter is amended as a new version with a reason; earlier versions stay viewable.

## Calculators
BMI (`calc:bmi`), computed and read-only. Every calculator lives in `packages/clinical-core/src/calc/`; golden values from brief §8.2 / §8.4, 100 % branch coverage enforced.

## Safety rules
| Rule | Where | Test |
|---|---|---|
| Allergy hard stop; override needs a reason, stored with the actor | `packages/clinical-core/src/rx/gates.ts` | `e2e/encounter.spec.mjs`, `prescription-engine.test.ts` |
| Allergies "not yet assessed" must be reviewed in the encounter | `backend/src/modules/encounters/allergies.ts` | `encounters.test.ts` |
| Signing refused until required fields, confirmations and prescription checks pass | `backend/src/modules/encounters/routes.ts` | `encounters.test.ts` |
| AI drafts reach a field only when the clinician inserts them; recorded as `P6_AI_ASSISTED` | `MediVault-main/components/clinical/encounter/` | `e2e/encounter.spec.mjs` |

## Documents produced
Encounter summary PDF and prescription PDF, rendered by the worker from sealed content ([documents](../modules/documents.md)).

## Known gaps
- Diagnosis coding needs the human-supplied ICD-10 / SNOMED files; until then clinicians record an uncoded reason.
- Interaction screening covers the audit-named pairs only; brand matching, dose ranges, Beers and QT lists need the drug files.
- Handwritten / e-pen prescriptions are refused; the §7.0.16 right-hand column is not built (the prescription is in the Decide step).
