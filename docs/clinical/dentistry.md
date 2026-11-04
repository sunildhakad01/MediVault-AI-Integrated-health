# Dentistry

Fields: [fields-dentistry](../generated/fields-dentistry.md) · API: [dental](../modules/dental.md) · evidence: [phase 10e](../validation/reports/phase10e-gate.md).

## Calculators (`calc/dentistry.ts`)
Local-anaesthetic maximum by agent, weight and adrenaline; CAL = PD + recession; BOP %, plaque %, sites ≥ 4 / ≥ 6 mm; worst interdental CAL; sextant roll-up with furcation; suggested stage and grade. Notation round-trips all 52 teeth through FDI, Universal and Palmer.

## Safety rules
| Rule | Enforced | Test |
|---|---|---|
| Local anaesthetic above the computed maximum is a hard stop; agents combine as fractions | procedure refused | `dental.test.ts`, `dental-api.test.ts`, `e2e/dental.spec.mjs` |
| Swelling with trismus or dysphagia raises an urgent banner; signing refused until escalation is recorded | `OBLIGATIONS_MISSING` | same |
| Positive habits make the oral cancer / OSMF screen required | obligations | same |
| Medical-risk banners: MI / stent < 6 months, INR > 3.5, MRONJ, ORN, IE prophylaxis, pregnancy, LA allergy | banner | same |
| Odontogram version N+1 never changes N; signed versions refuse update and delete | clinical-core + DB trigger | `dental.test.ts`, `dental-api.test.ts` |
| Procedures need a consent reference; voided with a reason, never deleted | API | same |

## Documents produced
Dental Rx PDF (`dental-rx-pdf.test.ts`) and encounter summary with odontogram items, procedures and periodontal summary. Patient page `/patient/dental` (en / hi): plan by tooth in words, latest Rx, next visit.

## Known gaps
- The §8.4 local-anaesthetic limits are pending clinical review (shown on screen); LA prescribed as a medicine is checked by the base engine only.
- BPE / CPITN are not derived. The odontogram is a schematic grid, not anatomical outlines.
- PDFs are English; Hindi on the patient page is a draft.
