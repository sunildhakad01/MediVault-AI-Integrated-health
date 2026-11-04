# Clinical Psychology / Counselling

Fields: [fields-psychology](../generated/fields-psychology.md) · API: [psych](../modules/psych.md) · evidence: [phase 10c](../validation/reports/phase10c-gate.md).

## Calculators (`calc/psychology.ts`)
PHQ-9, GAD-7, K10, PCL-5, AUDIT, EPDS, DASS-21 (subscale sums × 2), reliable change index. Scored on the server through `scoreInstrument`.

## Safety rules
| Rule | Enforced | Test |
|---|---|---|
| PHQ-9 item 9 > 0 makes risk fields and disposition required, with a red banner; signing refused until a safety plan exists | `SAFETY_PLAN_REQUIRED` | `psych.test.ts`, `psych-api.test.ts`, `e2e/psych.spec.mjs` |
| Process notes encrypted and author-only: other clinicians 404, administrators and patient 403, worker connection 0 rows, AI and reporting roles no SELECT | RLS + application encryption | `psych-api.test.ts` |
| Disabled or licensed instruments refused; external results only as numbers; enabling needs a customer licence reference | 403 `INSTRUMENT_NOT_ENABLED`, 409 `LICENCE_REQUIRED` | same |
| No prescribing by psychologists | 403; no prescription step | same |

## Documents produced
Patient page `/patient/therapy` (en / hi): Tele-MANAS 14416 first, goals, homework, progress with reliable-change wording, safety plan with print. Never process notes or raw risk text.

## Known gaps
- No instrument item wording is shipped; administration uses the official form and item numbers. Licences are human-owned.
- No SD or reliability norms are seeded, so reliable change shows only after a reviewer records them.
- Genogram, ecomap, exposure hierarchy and chain analysis are tables; sleep and mood diary grids and the report PDFs are not built.
