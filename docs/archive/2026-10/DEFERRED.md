> **SUPERSEDED — see [docs/STATUS.md](../../STATUS.md).** Archived 2026-10-02; kept for history only. Claims in this file are not current.

# DEFERRED — work deliberately not done, with rationale

Companion to `CHANGELOG_REMEDIATION.md`. Every entry states what was left, why,
and the estimated effort to close it. Nothing here is a silent partial.

---

## From Phase 1 (D-1 — portal intent policy)

### DEF-1.1 — Hospital portal retains the full clinical tier

**What:** The remediation spec prescribed `hospital: [...PATIENT_TIER, ...OPS_TIER]`
and warned against granting hospital the clinical tier "by default".

**What was done instead:** `hospital: [...PATIENT_TIER, ...OPS_TIER, ...CLINICAL_TIER]`.

**Why:** The spec assumed hospital did not already hold clinical intents. It did —
the pre-change allowlist contained all twelve (`clinical_case_analysis`,
`differential_diagnosis`, `treatment_suggestion`, `dosage_calculation`, …).
Implementing the spec literally would have been a **capability reduction** that
broke clinical queries which work today, violating the no-regressions rule, and
it would have been a behaviour change smuggled in under a bug fix in the same way
the spec was trying to prevent. The composition actually shipped is
capability-neutral: measured old-vs-new, hospital **lost nothing** and gained only
the seven patient-tier intents that D-1 is about.

**Open decision for the product owner:** whether the hospital surface *should* be
narrowed to operational/ward/compliance scope only. That is a product call with
clinical-safety implications, not a defect fix.

**Effort to close:** ~1h to narrow + re-run the fixture, once the decision is made.

### DEF-1.2 — Latent misconfiguration in the (unbuilt) `lab` portal

**What:** `PORTAL_DEFAULT_INTENT.lab` is `lab_interpretation`, but the lab portal's
`allowed_intents` uses a different string, `lab_value_interpretation`. The default
is therefore not in its own allowlist, so once that portal is enabled every query
that falls back to the default would be refused.

**Why not fixed now:** `lab` is one of the two "Future portals" in
`portal_policies.js` and is not wired to any route or user type. Fixing it now
would mean changing a surface with no tests and no consumers, outside D-1's scope.
Surfaced by the Phase 1 edge-case sweep, which is the point of running one.

**Effort to close:** ~15 min, whenever the lab portal is built. The same check
applies to `researcher` (verified correct: `research_literature` is in its list).

---

## From Phase 2 (D-2 — LLM model chain), partially landed early

Phase 2 is **not complete**. Only the model repointing landed, because Phase 1's
acceptance criterion ("a substantive grounded answer") is undemonstrable without a
working generation model.

### DEF-2.1 — CLOSED

All of it landed in Phase 2: four-tier chain, preflight, breaker (now
404-aware), capped jittered backoff, trace fields, config validator,
`.env.example`.

### DEF-2.3 — Preflight is not yet called on boot

`npm run ai:preflight` exists and passes, but nothing invokes it during Express
startup, so a decommissioned model would still be discovered by the first user
request rather than at boot.

**Why deferred:** the boot sequence is being restructured in Phase 7 (D-9,
health-gated startup and `/health/ready`). Adding a boot hook now would be
written twice. The preflight belongs in the same readiness path as the DB, Redis
and embedding-service checks.

**Effort to close:** ~30 min, inside Phase 7.

### DEF-2.4 — Groq free-tier capacity cannot sustain the classifier

Measured during Phase 1: 368 of 390 classifier calls fell back to the heuristic
under sustained load, because the free tier's tokens-per-minute budget is
exhausted. The policy is correct on both paths, so this is not a safety issue —
but LLM-grade classification is effectively unavailable at load.

**Options:** a paid Groq tier, moving classification onto the Gemini chain, or
caching classifications by normalised query. Needs a cost decision.

**Effort to close:** ~2h once the tier decision is made.

### DEF-2.2 — Model availability differs from the status doc

`PROJECT_STATUS.md` D-2 lists `gemini-2.5-flash` as available on the current key.
It is **listed** by the models endpoint but returns **404 on `generateContent`**
("no longer available to new users"). The listing endpoint is not evidence a model
is callable — the Phase 2 preflight must invoke each model, not enumerate them.

Verified callable by live invocation on 2026-08-19:
`gemini-3.6-flash`, `gemini-3.5-flash`, `gemini-3-flash-preview`,
`gemini-flash-latest`, `gemini-3.1-flash-lite`, `gemini-flash-lite-latest`.
`gemini-3.7-flash` returned 503 (high demand) — unsuitable as a pinned primary.

---

## Documents referenced by the spec that do not exist in this repo

### DEF-0.1 — Missing compliance documents

The remediation spec cites `MediVault_India_Compliance_Cloud_Benchmark_Report.md`
and `COMPLIANCE_REGISTER.md`, and Phase 8.7 requires editing both (including
correcting a byline in the latter). **Neither file exists anywhere in the repo**
(verified by a full-tree search excluding `node_modules`). The regulatory
constraints they carry are being honoured as stated in the spec, but Phase 8.7
cannot edit documents that are absent.

**Needed from the user:** the files themselves, or confirmation that they should
be authored fresh as part of Phase 8.

### DEF-0.2 — `MEDIVAULT_STATUS.md` is actually `MediVault-main/PROJECT_STATUS.md`

The spec's source-of-truth filename does not exist; the document it describes
(v2.0.0, live-verified 2026-08-16, identical section structure) is
`MediVault-main/PROJECT_STATUS.md`. Treated as the same document. The Phase 13
deliverable "rewrite `MEDIVAULT_STATUS.md` to v3.0.0" will be applied to
`PROJECT_STATUS.md` unless told otherwise.

---

## Test-harness note (not deferred work, but required knowledge)

`backend/scripts/e2e-smoke.js` takes its fixture IDs as **command-line arguments**
(`process.argv[2..4]`), not from the database. Run bare, 9 of its 19 steps fail on
undefined route params and it reports 10/19 — which looks exactly like a
regression and is not one. Correct invocation:

```bash
node backend/scripts/e2e-seed.js      # prints JSON with the ids
node backend/scripts/e2e-smoke.js <patientId> <doctorId> <appointmentId>
```

This belongs in `RUNBOOK.md` at Phase 13.
