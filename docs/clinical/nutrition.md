# Nutrition & Dietetics

Fields: [fields-nutrition](../generated/fields-nutrition.md) · API: [nutrition](../modules/nutrition.md) · evidence: [phase 10a](../validation/reports/phase10a-gate.md).

## Calculators (`calc/nutrition.ts`)
BMI band with Asian-Indian cut-offs (overweight ≥ 23, obesity ≥ 25, labelled on screen), waist risk, WHR, BMR (Mifflin-St Jeor), TDEE, IBW (Devine), adjusted body weight, protein target, fluid (adult / paediatric), weight change %. Stored with calculator, version and inputs.

## Safety rules
| Rule | Enforced | Test |
|---|---|---|
| Unsafe goal below BMI 18.5; energy floors 1,200 / 1,500 unless a supervised-programme reason; deficit ≤ 1,000; no deficit under 18 y | publish refused, 422 `PLAN_UNSAFE` | `nutrition.test.ts`, `nutrition-api.test.ts`, `e2e/nutrition.spec.mjs` |
| Eating-concern checklist locks out: no decision or REFER blocks; CONTINUE needs a rationale | publish refused | same |
| Published plan versions immutable; a later version needs a reason | DB trigger | `nutrition-db.test.ts` |

## Documents produced
Diet plan PDF (en / hi, household measures, Devanagari font). Patient page `/patient/diet-plan`: schedule, targets, weight log stored as patient-reported (P4).

## Known gaps
- Paediatric growth references are not shown (human-supplied data); deficit plans are disabled under 18.
- NRS-2002 and IDRS are recorded as scores; GLIM records the stage the clinician chose. SCOFF is not enabled (§8.3).
- No diet templates are seeded (clinical content); clinicians save their own. Hindi strings are a draft awaiting a translator.
