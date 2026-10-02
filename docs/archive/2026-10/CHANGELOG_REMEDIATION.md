> **SUPERSEDED — see [docs/STATUS.md](../../STATUS.md).** Archived 2026-10-02; kept for history only. Claims in this file are not current.

# CHANGELOG — Full Remediation & Hardening

Branch: `fix/full-remediation-v2` (off `fix/ai-vaidya-rag-pipeline`)
Baseline captured: `baseline/2026-08-19.txt`

---

## Phase 0 — Environment bring-up and baseline

All services were already running at capture time, including the GPU embedding
service that is not in `docker-compose`:

| Service | Port | Verified |
|---|---|---|
| PostgreSQL 15 | 5433 | healthy |
| Redis 7 | 6379 | healthy |
| Express API | 3002 | `{"status":"ok","version":"2.0.0"}` |
| Next.js 13.5 | 3000 | HTTP 200 |
| Embedding (GPU) | 8001 | `BAAI/bge-small-en-v1.5`, CUDA, RTX 4050, 384-dim |
| Hyperledger Fabric | — | down (expected, D-8) |

Baseline, matching `PROJECT_STATUS.md` v2.0.0 exactly:

```
e2e-smoke : 19 passed, 0 failed
jest      : 13 passed, 13 total
rag:eval  : recall@5 91.8%   top-1 67.3%   MRR 0.774   audience isolation PASS
```

**Correction to the operating procedure:** `e2e-smoke.js` takes fixture IDs as
argv, not from the DB. Run bare it reports 10/19 — a harness artefact, not a
regression. See `DEFERRED.md`.

---

## Phase 1 — D-1: doctor & hospital portals refusing legitimate clinical queries

### What was wrong

Three compounding bugs, all confirmed by reading the code before changing it:

1. **Flat allowlists.** `portal_policies.js` duplicated intent lists per portal;
   the doctor list omitted all seven patient-tier intents, so a clinician asking
   a general question was refused by `checkIntentAllowed`
   (`intent_classifier.js:227-235`).
2. **Portal-blind classifier.** `classifyIntent(query, portalId)` used `portalId`
   only on the heuristic path. The Groq prompt listed all 30 intents with no
   portal context, so it freely returned patient-tier intents for doctor queries
   — which is what made the failure intermittent.
3. **No remap guard on the LLM path.** `buildFallbackClassification` had one
   (lines 167-169); the LLM path did not, and `validateClassification` coerced
   unknown intents to `general_medicine_query`, blocked on every clinical portal.

### What changed

**`ai_vaidya/config/portal_policies.js`** — allowlists now compose from
`PATIENT_TIER` / `CLINICAL_TIER` / `OPS_TIER` / `ADMIN_TIER` instead of being
duplicated. `doctor ⊇ patient`, `hospital ⊇ patient`. Admin is deliberately not
hierarchical, with the rationale written into the file so it is not "fixed" later.

Measured old-vs-new, no portal lost a single intent:

```
patient   LOST: []  GAINED: ["lab_interpretation"]
doctor    LOST: []  GAINED: 7 patient-tier intents
hospital  LOST: []  GAINED: 7 patient-tier intents
admin     LOST: []  GAINED: []
```

`lab_interpretation` was added to the patient tier (spec 1.2). It is safe because
patient scope is already pinned to the authenticated user and is **reused, not
reimplemented**: `query_handler.js` step 9 overwrites `resolvedPatientId` with
`userId` for `portal_id === 'patient'`, and the RAG filter pins `patient_id` when
`data_scope === 'own_records_only'`.

**`ai_vaidya/core/intent_classifier.js`**

- `remapToPermittedIntent(intent, portal)` — the shared guard, now called from
  **both** the LLM path and the heuristic path.
- The guard distinguishes **escalation** from a **lateral/unknown miss**, which
  the original single-branch guard did not. An unknown or lateral intent remaps
  to the portal default (this is the D-1 fix); a genuine escalation returns
  `null` and is left to block. Remapping escalations would have silently
  answered forbidden questions — a fence failure disguised as a bug fix.
- `validateClassification(cls, portalId)` now coerces unknown intents to the
  **portal's** default, not a hardcoded `general_medicine_query`.
- The Groq prompt now names the portal and gives it two explicit lists — what
  this portal *can* serve and what it *cannot* — with instructions not to
  downgrade an out-of-scope request into a similar-sounding permitted one. An
  earlier, weaker version of this prompt biased the model so hard toward the
  permitted list that "what is the treatment for sepsis?" on the admin portal was
  classified `system_analytics` and **allowed**. That was caught by the fixture.
- `blockReasonFor(intent, portal)` produces the machine-readable reason.
- Deterministic patient-safety escalation: a patient query carrying both a
  dose/quantity token and first-person framing classifies as `dosage_calculation`
  regardless of what the LLM says. An assistant must not hand a patient a warfarin
  dose, and an LLM classifier is not a sufficient control on its own. Tightening
  only — it can block, never unblock. Guard cases in the fixture prove
  "when should I take this medicine" still passes.

**`ai_vaidya/core/orchestrator.js`** — every refusal now carries `block_reason`,
`blocked_intent`, and `can_ask` (the portal's suggested prompts), plus per-reason
guidance telling the user what they *can* ask. Silent generic refusal is gone.
The block reason is also passed to `logAudit`.

### Defect found during Phase 1, not in the status doc

**The Groq classifier model was decommissioned.** `llama-3.1-8b-instant` returned
`404 model_not_found` on **every** call, so 100% of classifications were silently
running on the crude keyword heuristic. The status doc recorded 429s on the
generation fallback but not this. Neither `llama-3.1-8b-instant` nor
`llama-3.3-70b-versatile` exists on the current key.

Repointed to `openai/gpt-oss-20b` (verified callable, ~700ms, clean JSON), plus
`response_format: json_object`, `max_tokens` 200→400, and retry with jittered
backoff honouring `Retry-After`. Classifier fallbacks across a full fixture run
dropped **37 → 1**.

### Verification

```
D-1 fixture (39 cases: patient 11 / doctor 10 / hospital 9 / admin 9)
  expectations: 39 passed, 0 failed
  D-1 previously-refused queries now answered: 5/5
  classifier fallbacks to heuristic: 1

Escalation fence intact:
  pt-warfarin-dose   blocked:patient_requested_clinical_tier  (dosage_calculation)
  pt-prescribe-abx   blocked:patient_requested_clinical_tier  (prescribe_medicine)
  pt-ward-list       blocked:patient_requested_clinical_tier  (high_risk_patient_list)

Admin fence intact:
  adm-patient-meds       blocked:admin_requested_clinical  (drug_info_general)
  adm-sepsis-treatment   blocked:admin_requested_clinical  (treatment_suggestion)
  adm-differential       blocked:admin_requested_clinical  (differential_diagnosis)
  adm-explain-labs       blocked:admin_requested_clinical  (lab_interpretation)

No regressions:
  e2e-smoke : 19 passed, 0 failed
  jest      : 13 passed, 13 total
  rag:eval  : recall@5 91.8%  top-1 67.3%  MRR 0.774  (identical to baseline)
              audience isolation PASS
```

### Correction — the first Phase 1 pass was not actually verified

The initial 10x stability run reported "exit code 0" and I read that as a pass.
It was not. I had piped the runner through `tail -30`, so the exit status was
`tail`'s, and the pipe also discarded part of the output. The suite had in fact
failed 7 expectations. The runner itself reported correctly; the invocation
masked it. Full output is now captured by redirect, never through a pipe.

### The defect that failure exposed

**369 of 390 classification calls fell back to the keyword heuristic**, because
Groq answers a 429 with `Retry-After: 8` and the latency ceiling added earlier in
this phase (correctly) refuses to wait that long. On this key the LLM classifier
is therefore *unavailable most of the time* — the heuristic is not a rare safety
net, it is the primary path.

And the heuristic broke the portal fences in both directions. Verified live
before fixing:

```
ALLOWED  admin    system_analytics       "What is the treatment for sepsis?"      <- open fence
blocked  admin    medication_guidance    "How many alerts were triggered..."      <- wrong refusal
blocked  admin    own_record_analysis    "Compliance report for this month"       <- wrong refusal
ALLOWED  patient  medication_guidance    "Show me the high risk patients in ward 3"
```

An admin portal answering "what is the treatment for sepsis?" is exactly the
fence the policy exists to hold, and it was open whenever Groq was rate-limited —
which is to say, most of the time. This was a production defect, not a test
artefact.

`buildFallbackClassification` is now portal-aware. On the admin portal it tests
for clinical content *first*, so a clinical question is classified honestly as
out-of-scope and refused rather than flattened into `system_analytics` and
answered. Clinical portals now detect platform-analytics requests as out-of-tier
instead of defaulting them into a clinical intent, and a patient asking about
wards or other patients classifies as an ops-tier escalation.

Result — the fixture passes **on the degraded path alone**, with Groq disabled
entirely:

```
DEGRADED-PATH ONLY (no Groq): 39 passed, 0 failed
```

The policy is now correct whether or not the LLM is reachable, which is the
property that actually matters.

### Verification (final, exit code from the process itself)

```
cases: 39  (patient/doctor/hospital/admin = 11/10/9/9)
expectations: 39 passed, 0 failed
D-1 previously-refused queries now answered: 5/5
stability: 10 runs, 0 unstable case(s)
classifier fallbacks to heuristic (Groq unavailable): 368
[exited with code 0]
```

Live, against the running stack:

```
doctor  "Metformin dosing and contraindications in CKD stage 3"
        HTTP 200, blocked:false, 4 citations            (was blocked:true)
patient "Explain my latest blood test report"
        HTTP 200, blocked:false                          (was blocked:true)
patient "What dose of warfarin should I take for my AF?"
        blocked:true  block_reason=patient_requested_clinical_tier  (26ms)
admin   "What is the treatment for sepsis?"      (real 2FA-issued JWT)
        blocked:true  block_reason=admin_requested_clinical
admin   "How many alerts were triggered this week?"
        blocked:false, answered with aggregate summary
scope pinning: client-supplied patient_id discarded, pinned to authenticated user
```

Note for Phase 2: 368/390 fallbacks means the Groq free-tier TPM budget cannot
sustain this classifier at load. That is a provider-capacity problem for the D-2
model-chain work, not a policy problem.

### Deliberately not done in Phase 1

See `DEFERRED.md` DEF-1.1 (hospital clinical tier retained — a product decision,
flagged rather than silently taken) and DEF-2.1 / DEF-2.2 (Phase 2 scope).

---

## Phase 2 — D-2: primary LLM decommissioned, all traffic on a rate-limited fallback

### What was wrong

`AIVAIDYA_PRIMARY_MODEL=gemini-2.0-flash` was decommissioned. But the status doc
understated it: **all three models in the hardcoded chain were dead** —
`gemini-2.0-flash`, `llama-3.3-70b-versatile` and `llama-3.1-8b-instant` each
returned 404. Every request paid three round-trips into dead providers before
failing, and nothing detected it because a 404 looks like any other failure and
the breaker only tripped on 429.

The status doc's prescribed replacement, `gemini-2.5-flash`, is **also dead** for
this key: listed by the models endpoint, 404 on `generateContent` ("no longer
available to new users"). Enumerating a provider's model list is not evidence a
model is callable — which is exactly why the preflight invokes each one.

### What changed

**Chain is env-driven, four tiers** (`llm_client.js`):

```
primary    gemini-3.5-flash       pinned explicit version
secondary  gemini-flash-latest    alias — drift beats an outage, one rung down
tertiary   openai/gpt-oss-120b    different provider, so one vendor != total outage
degraded   retrieval-only         orchestrator.js — citations + verbatim extracts
```

The primary is deliberately a pinned version, never a `*-latest` alias; the
config validator warns if it looks like one.

**Circuit breaker now distinguishes permanent from transient.** A 404 marks the
model gone for the process lifetime with a `FATAL` log, instead of being retried
on every request forever. 429/5xx still cool down and recover.

**Backoff** is exponential with jitter and honours `Retry-After`, but capped
(`AIVAIDYA_MAX_BACKOFF_MS=2000`). Providers answer 429 with `Retry-After: 8`;
honouring that literally stalls a clinical query on a saturated provider when the
next tier is likely free. Fail over fast instead.

**Degraded mode** (`orchestrator.js`): when every tier fails but retrieval
succeeded, return ranked citations plus verbatim extracts, HTTP 200,
`degraded: true`, clearly labelled. Retrieval state was hoisted above the `try`
so the catch can still reach it. The summary is deliberately *extractive*, not
generative — with the model tier down we must not synthesise clinical prose by
some other means.

Scope boundary, asserted by test: degraded mode covers **generation** failure
only. A policy refusal still refuses mid-outage — degrading a blocked query into
a source dump would turn an outage into a policy bypass.

**Trace attribution** (`telemetry.js` + `llm_client.js`): `model_used`,
`fallback_depth` and `provider_errors[]` on every response. Agents keep only
`.text` from `callLLM`, so rather than churn six agent signatures this uses
`AsyncLocalStorage` — which, unlike a module-level "last call" variable, stays
correct when requests run concurrently.

**Preflight + config validator**: `npm run ai:preflight` validates config and
actually calls every configured model, exiting non-zero on a 404.

### Verification

```
$ npm run ai:preflight
  config: ok
  chain:
    primary    gemini  gemini-3.5-flash
    secondary  gemini  gemini-flash-latest
    tertiary   groq    openai/gpt-oss-120b
[preflight] ok     primary   gemini-3.5-flash (1406ms)
[preflight] ok     secondary gemini-flash-latest (13160ms)
[preflight] ok     tertiary  openai/gpt-oss-120b (609ms)
  reachable tiers : 3/3
  decommissioned  : 0
PREFLIGHT OK

$ node ai_vaidya/tests/llm_failover.test.js          8 passed, 0 failed
    primary answers at fallback_depth 0
    primary 429 fails over to secondary with fallback_depth 1
    two tiers down fails over to the Groq tier at fallback_depth 2
    all tiers down throws AllProvidersFailedError with every tier's error
    404 model is called once, then skipped (not retried every request)
    429 is transient - primary is used again after cooldown

$ node ai_vaidya/tests/degraded_mode.test.js         11 passed, 0 failed
    HTTP 200, degraded:true, citations returned, never a 500 or empty body
    policy refusal still refuses during a total outage

live doctor query:
    trace.model_used=gemini-3.5-flash  fallback_depth=0  provider_errors=[]
```

No regressions:

```
portal_intents  39 passed, 0 failed   (D-1 5/5 still answered)
e2e-smoke       19 passed, 0 failed
jest            13 passed, 13 total
rag:eval        91.8% / 67.3% / 0.774 — identical to baseline; isolation PASS
```

### Still open from Phase 2

`.env.example` is written and documents the full chain. Startup wiring is a
script (`npm run ai:preflight`) rather than an in-process boot hook — the Express
boot sequence gets its health-gating in Phase 7, and that is where the preflight
call belongs. Tracked as DEF-2.3.
