# Runbook — break-glass review

Break-glass is emergency access to a patient's record without consent (brief §3.4). Only doctors
and nurses can open it, only at a hospital with emergency services; it needs a fresh step-up, a reason (`EMERGENCY_TREATMENT`,
`PATIENT_UNCONSCIOUS`, `IMMINENT_RISK_TO_LIFE`, `OTHER`) and a description of at least 20
characters, lasts **60 minutes**, shows a
red banner to the clinician, and appears in the patient's own access log. Every read under it is in
`access_audit` with basis `BREAK_GLASS` and the session id.

## Who reviews, and when

- The hospital's administrators, within **72 hours** of the session starting (`reviewDueAt`).
- At the start, each hospital admin is notified ("emergency access to a patient record").
- Hourly, the worker job `breakglass.overdue` re-alerts the admins about every session past its
  review time. The Phase 12 alert "any break-glass" pages on-call as well.

## How to review

1. Hospital portal → **Emergency access** (`/hospital/break-glass`), or
   `GET /api/v1/break-glass/reviews` (`?all=true` includes reviewed ones). Overdue sessions are first.
2. For each session, check: who opened it, the reason, when, how long, and what was read (the
   access log entries for that session id). Compare with the clinical context — was the patient
   actually in the emergency department, admitted, unconscious?
3. Record the outcome with notes (at least 5 characters):
   - `JUSTIFIED` — the access matched a genuine emergency;
   - `NOT_JUSTIFIED` — it did not: start the hospital's disciplinary / HR process and inform the
     DPO, who decides whether the patient must be told beyond what their access log already shows;
   - `ESCALATED` — unclear or serious: hand to the DPO / medical superintendent.
4. The outcome, notes, reviewer and time are stored on the session and audited. Reviews cannot be
   edited or deleted afterwards.

## Patterns that need a look even when each case was justified

- The same clinician opening break-glass repeatedly, or for patients outside their department.
- Sessions opened just after a consent was revoked or refused.
- Many reads in one session, or reads of categories unrelated to the emergency.
Raise these with the medical superintendent; a pattern of misuse is an incident
([incident-response.md](incident-response.md), SEV2 or SEV1 if PHI was misused).
