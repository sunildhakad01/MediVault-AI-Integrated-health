# Phase 11 — AI-Vaidya hardening — gate report

Date 2026-10-25 · branch `release/trl4` · tasks 11.1–11.14 (commits from `d2d9023` to the one adding this report)

**Verdict: Gate 11 is not passed.** Every Gate 11 check that is code passes. Two Phase 11 targets are not met and stay open:

- **11.6:** red-flag sensitivity on unseen wording is 0.455, against a target of ≥ 0.95.
- **11.9:** retrieval recall@5 is 65.3 %, below its 75 % floor, after the corpus repair.

Both need a person to act (see "Open").

## Gate 11 (brief §6 Phase 11)

| Check | Result | Evidence |
| --- | --- | --- |
| Red-flag metrics report | ❌ target not met | [raw/redflags-gate11-2026-10-24.json](raw/redflags-gate11-2026-10-24.json) (`npm run ai:redflags`, at this head). Deterministic layer (`core/red_flags.js`):<br>• development set: 330 cases (180 emergencies), sensitivity 1.0, specificity 1.0;<br>• **held-out set: 58 cases (33 emergencies), sensitivity 0.455 (18 missed), specificity 1.0.**<br>The rules fit the wording they were written against and miss unseen phrasing; the model escalation layer is not measured (that needs live provider calls). Tests: `redflags.test.ts` (6). The development set is asserted at ≥ 0.95; the held-out set is measured and reported here, not asserted |
| De-identification suite: seeded canaries never in outbound payloads | ✅ | `outbound_canary.test.ts` (4). Sixteen canary identifiers are covered: name parts, phone in two formats, email, ABHA number and address, MRN, Aadhaar, street address, dates in two formats, internal patient id. None appears in any recorded outbound URL or body: intent classification, embedding (Gemini), re-ranking (Hugging Face cross-encoder), generation and formatting. Retrieval really runs in this test since 2026-10-24 (the store used to be empty). Documents are never sent to a provider outside India. `deidentify.test.ts` (4) |
| Cross-patient cache probe | ✅ | `caches.test.ts` (4). A cached general answer is served again only to the same user; a question that needs the patient's records is never cached; neither is one carrying anything personal; the PHI check flags placeholders and identifier patterns |
| Text-to-SQL attack corpus (≥ 30, incl. `SELECT * FROM prescriptions`, CTE tricks, `pg_catalog`) all rejected | ✅ | `sql_guard.test.ts`: 42 attacks refused, among them `SELECT * FROM prescriptions`, CTE over PHI, a CTE named like `aikosh_`, `pg_catalog.pg_authid`, `information_schema`, subqueries, UNION, `pg_sleep`, file reads, `set_config`, two statements, DML/DDL, `COPY … PROGRAM`, raw rows, window functions, `string_agg`. 6 ordinary aggregate questions pass, with cells under 5 suppressed. Against PostgreSQL as `mv_ai_ro`: `aikosh-sql.test.ts` |
| AI burst (k6): no request > 20 s, degraded mode clean | ✅ | [raw/gate11-burst-2026-10-24.md](raw/gate11-burst-2026-10-24.md), 26/26 checks (`backend/scripts/gate11-burst.mts`, `load/ai-burst.mjs`). Set-up: compose.test.yml stack, 2 API replicas; the AI service holds no provider key and every provider is a local stub; 40 fresh synthetic patients per mode. Across 1,957 requests: 0 server errors, and every answer has its `ai_audit` row.<br>• Healthy: max 4.7 s.<br>• Slow (past the deadline): max 18.1 s, the service's own deadline answering.<br>• Models down: max 4.4 s, 430 degraded extract answers, 0 errors.<br>• Everything down: max 4.3 s, honest error answers.<br>Emergency answers came in every mode. Two earlier attempts are void: the stub never replied (its own bug), then the machine was suspended mid-run. The driver now fails a run that does not keep to schedule |

## Phase 11 tasks

| Task | Result | Evidence |
| --- | --- | --- |
| 11.1 AI service behind the API, signed internal token | ✅ | `ai-api.test.ts`, `internal_token.test.ts`, `e2e/ai-vaidya.spec.mjs` |
| 11.2 De-identification, residency | ✅ (B-14 partly) | `deidentify.test.ts`, `outbound_canary.test.ts`. Untitled names the API does not know are not detected (no NER) |
| 11.3 Caches per actor, after consent | ✅ | `caches.test.ts` |
| 11.4 Text-to-SQL guard | ✅ | `sql_guard.test.ts`, `aikosh-sql.test.ts` |
| 11.5 History limits, injection per turn | ✅ | `history.test.ts` |
| 11.6 Emergency detection | ❌ open | held-out sensitivity 0.455 (above); model layer not measured; clinical review of the rules and labels pending |
| 11.7 Safety filter judges, never edits | ✅ | `safety.test.ts` |
| 11.8 Degraded mode through the same controls | ✅ | `degraded.test.ts`; burst `llm_down` mode |
| 11.9 Intent policy, model probe, corpus cleanup, provenance tag | ❌ open | D-1, D-2, D-7 fixed (`intent_policy.test.ts`). Corpus cleaned and the 860 chunks re-embedded (`reembed.test.ts`). **But golden-set recall@5 fell from 87.8 % to 65.3 % (offline re-ranker, floor 75 %)**: the fine-tuned embedding model was trained on the fragment-laden text. [raw/rag-reembed-2026-10-24.md](raw/rag-reembed-2026-10-24.md) |
| 11.10 Every AI request audited, fail closed | ✅ | `ai-api.test.ts`; burst (every answer audited) |
| 11.11 AI never writes clinical data; AI-assisted provenance | ✅ | `ai-draft-panel.test.tsx`, `encounters.test.ts`, `ai-api.test.ts` › clinical boundary, `e2e/encounter.spec.mjs` |
| 11.12 Deadline, daily caps, server-side disclaimer, retrieval off the event loop | ✅ | `limits.test.ts`, `ai-api.test.ts` › daily caps (4), `audit-chain.test.ts`, `search_worker.test.ts` (7); burst `slow` mode |
| 11.13 Alternate retrieval paths filter alike | ✅ | `retrieval_paths.test.ts` (11; fails against the old code); pgvector path deleted |

## Other evidence

| Command | Result |
| --- | --- |
| `npm run verify:quick` | ✅ lint 0, typecheck 0; API 83, web 67, clinical-core 201, AI service 118 |
| `npm run knip` | ✅ 0 unused files or dependencies (the practice page now imports its form statically; knip did not follow its `next/dynamic` import) |
| `npm run test:integration -w backend` | ✅ **244/244 in one run** ([raw/integration-phase11-2026-10-25.txt](raw/integration-phase11-2026-10-25.txt)). The three earlier attempts are kept:<br>• attempt 1: the machine slept overnight, test databases unreachable;<br>• attempt 2: a date time-bomb in `psych-api.test.ts` (the expected age at test moved on 2026-10-20), fixed in `a99f169`;<br>• attempt 3: the audit sealer read the app's clock (N-58), fixed in `3aecbec` |
| `NEXT_DIST_DIR=.next-build npm run bundle:budget` | ✅ 80 routes ≤ 250 kB; largest the encounter screen, 245.0 kB (the AI draft panel loads lazily); `/ai-vaidya` 222.6 kB; `/register/practice` 216.8 → 220.3 kB (static import). [raw/bundle-budget-2026-10-25-phase11.json](raw/bundle-budget-2026-10-25-phase11.json) |
| `npm run test:e2e` against the production build | ✅ **51/51 in one run** (20.0 min). The axe crawl covered 76 screens with 0 serious / critical violations. [raw/e2e-prod-phase11-2026-10-25.txt](raw/e2e-prod-phase11-2026-10-25.txt). Two earlier attempts are void and kept: attempt 1 ran without the E2E seed, so the E2E doctor's two-step factor was still enrolled; attempt 2 had a mid-run dev API restart, caused by an edit under `backend/`, which made the practice sign-up fail. Both raw outputs are kept |

## Found and fixed during the gate

- **N-55:** PostgreSQL restarted every 20 s whenever the backup repository was unreachable. It ran as PID 1 and took pgBackRest's orphaned archive helper for a crashed backend. Fixed with `init: true` (`7f9661c`).
- **N-57:** embedding and re-rank calls ignored the request deadline (`0c72b60`).
- **N-58:** the audit sealer's settle cut-off came from the worker's clock, not the database's (`3aecbec`).

## Open

1. **11.6 red flags.** Needs:
   - a clinician to review `core/red_flags.js` and both labelled sets;
   - more held-out wording;
   - a decision on measuring the model escalation layer, which uses provider quota.
   Not to be tuned against the held-out set.
2. **11.9 retrieval quality.** Steps:
   - export training pairs from the cleaned corpus (`npm run rag:trainpairs`; deterministic queries, no model calls);
   - have a clinician sample-review the pairs, which the training notes require;
   - retrain (`services/finetune/train_embeddings.py`) and re-embed with `--all`;
   - re-run the eval.
   Both earlier stores are kept for a one-step revert.
3. **N-56.** The patient dose rule refuses "How much water should I drink every day?". It is a tightening-only safety rule, so narrowing it needs clinical sign-off and a set of dose questions that must still be refused.
4. Nurse and pharmacist AI tiers are deferred (STATUS open item).
5. **B-14 remainder:** names the API does not know are not detected.

Nothing here is a claim of DISHA or HIPAA compliance or of production readiness.
