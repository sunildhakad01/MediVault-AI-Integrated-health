# Progress — current: Phase 14 hand-over done; open: the soak, committing the 2026-11-25 work (blocked on the host), and human items for Gates 11–13

| Phase | Status | Gate evidence |
|---|---|---|
| 0 Recon & containment | ✅ 2026-10-02 | [phase0-gate.md](../validation/reports/phase0-gate.md) |
| 1 Toolchain, workspaces, upgrades, CI | ✅ 2026-10-02 (CI not yet run on GitHub — see blockers) | [phase1-gate.md](../validation/reports/phase1-gate.md) |
| 2 Data foundation | ✅ 2026-10-02 | [phase2-gate.md](../validation/reports/phase2-gate.md) |
| 3 Identity, sessions, MFA | ✅ 2026-10-03 | [phase3-gate.md](../validation/reports/phase3-gate.md) |
| 4 Authz, tenancy, consent, audit | ✅ 2026-10-03 | [phase4-gate.md](../validation/reports/phase4-gate.md) |
| 5 API correctness | ✅ 2026-10-04 | [phase5-gate.md](../validation/reports/phase5-gate.md) |
| 6 Storage (remove IPFS/Fabric) | ✅ 2026-10-04 | [phase6-gate.md](../validation/reports/phase6-gate.md) |
| 7 Runtime / scaling | ✅ 2026-10-04 | [phase7-gate.md](../validation/reports/phase7-gate.md) |
| 8 Frontend foundation | ✅ 2026-10-06 | [phase8-gate.md](../validation/reports/phase8-gate.md) |
| 9 Clinical core | ✅ 2026-10-06 | [phase9-gate.md](../validation/reports/phase9-gate.md) |
| 10 Specialty workspaces (a–f) | ✅ 2026-10-17 (10a ✅ · 10.P ✅ · 10b ✅ · 10c ✅ 2026-10-06 · 10d ✅ · 10e ✅ 2026-10-07 · 10f ✅ 2026-10-17) | [10a](../validation/reports/phase10a-gate.md) · [10.P](../validation/reports/phase10p-gate.md) · [10b](../validation/reports/phase10b-gate.md) · [10c](../validation/reports/phase10c-gate.md) · [10d](../validation/reports/phase10d-gate.md) · [10e](../validation/reports/phase10e-gate.md) · [10f](../validation/reports/phase10f-gate.md) |
| 11 AI-Vaidya hardening | ⏳ 11.1–11.5, 11.7–11.8, 11.10–11.13 ✅ · 11.6 and 11.9 blocked on a human (§4) · Gate 11 run 2026-10-25: every code check passes | [phase11-gate.md](../validation/reports/phase11-gate.md) (not passed) |
| 12 Observability, edge, CI/CD | ⏳ 12.1–12.9 ✅ · Gate 12 run 2026-11-04: dashboards, 5xx burst → alert, ZAP, Trivy pass · "all workflows green" needs the branch pushed | [phase12-gate.md](../validation/reports/phase12-gate.md) (not passed) |
| 13 TRL-4 validation | ⏳ 12 of 13 V-items met 2026-11-25 · soak not run · V3 needs the history purge | [phase13-gate.md](../validation/reports/phase13-gate.md) (not passed) · [TRL4_EVIDENCE](../validation/TRL4_EVIDENCE.md) |
| 14 Docs & hand-over | ✅ 2026-11-24 §10 set, archive, generated docs, docs:check, final STATUS | [phase14-gate.md](../validation/reports/phase14-gate.md) |

Phases 1–10: every task is done; the task lists and evidence are in each phase's gate report (linked above).

## Phase 11 tasks (brief §6 Phase 11)
- [x] 11.1 Move `ai_vaidya` → `services/ai-vaidya`; `POST /api/v1/ai/query` through the API (tier from the role, patient scope + per-category consent, context built under RLS, 60-s Ed25519 token bound to the body, `ai_audit` per request); Next.js AI routes removed; compose service — `ai-api.test.ts` (8), `internal_token.test.ts` (7), `e2e/ai-vaidya.spec.mjs`
- [x] 11.2 De-identification at the service boundary (API-listed identifiers + patterns, dates relative, history per turn, re-identified answers); provider residency; no documents to `NON_IN` providers — `outbound_canary.test.ts` (4), `deidentify.test.ts` (4), `ai-api.test.ts`; untitled unknown names not detected (B-14 remainder)
- [x] 11.3 Caches after consent, keyed by actor, never with patient context or anything personal (PHI check before every write), hit telemetry (B-16, D-6) — `caches.test.ts` (4)
- [x] 11.4 Text-to-SQL parsed (libpg-query) and confined to `aikosh_*`, allow-listed nodes / functions, aggregate-only with small-cell suppression, mv_ai_ro READ ONLY 3 s (B-15, D-4) — `sql_guard.test.ts` (attack corpus 42), `aikosh-sql.test.ts` (3)
- [x] 11.5 Conversation history: user / assistant only, last 10 turns × 2,000 characters, sanitised, de-identified, injection checked on every turn (F-AI-3) — `history.test.ts` (2)
- [ ] 11.6 Emergency detection + `redflags.jsonl` (≥ 200 cases, sensitivity ≥ 0.95) (F-AI-4, B-44) — blocked on a human: deterministic layer done (`core/red_flags.js`, `redflags.test.ts`): development set 330 cases 1.0 / 1.0, held-out 58 cases **sensitivity 0.455** / specificity 1.0 → target not met on unseen wording; LLM escalation layer not measured (needs live provider calls); clinical review of rules and labels pending
- [x] 11.7 Safety filter judges, never rewrites: regenerate once with the broken rules, else a fixed refusal; the formatted text is re-checked (F-AI-5, B-45) — `safety.test.ts` (4)
- [x] 11.8 Degraded mode through the same output controls and audit; no fallback into another vector space — retrieval off with a notice (B-47, B-48) — `degraded.test.ts` (4)
- [ ] 11.9 Intent policy, model probe, corpus cleanup, provenance tag (D-1, D-2, D-5, D-7) — D-1, D-2, D-7 fixed (`intent_policy.test.ts`, 7); corpus cleaned (0 fragments) and the 860 repaired chunks re-embedded 2026-10-24 (`reembed.test.ts`); open: golden-set recall@5 fell to 65.3 % (floor 75 %) because the fine-tuned embedder was trained on the uncleaned text — export pairs from the cleaned corpus, clinician sample review, retrain, re-embed `--all` (`docs/validation/reports/raw/rag-reembed-2026-10-24.md`)
- [x] 11.10 `ai_audit` for every request that reaches the API (refusals included; engine refusals in `access_audit`), de-identified prompt hash, residency, cost when priced, fail closed (B-22, D-3) — `ai-api.test.ts` (10)
- [x] 11.11 Clinical boundary: "AI draft — review before use" panel in the encounter (lazy), insert only by the clinician into a free-text field they choose, provenance `P6_AI_ASSISTED` counted at signing and recorded in the signed content (`_ai_assistance`); AI writes no clinical row and never touches process notes — `encounters.test.ts`, `ai-api.test.ts` (clinical boundary, 2), `ai-draft-panel.test.tsx` (2), `e2e/encounter.spec.mjs`
- [x] 11.12 20 s deadline, cost caps, server-side disclaimer, retrieval off the event loop — AI-9, AI-10, AI-11, AI-12 fixed (`limits.test.ts`, `ai-api.test.ts` › daily caps, `audit-chain.test.ts`, `search_worker.test.ts`)
- [x] 11.13 Alternate retrieval paths honour audience + patient filters — AI-13 fixed (`retrieval_paths.test.ts`); pgvector path deleted
- [x] 11.14 Gate 11 run (red-flag metrics, de-identification canaries, cross-patient cache probe, text-to-SQL attack corpus, AI burst k6 26/26, integration 244/244, production E2E, bundle budget) — [report](../validation/reports/phase11-gate.md): not passed while 11.6 and 11.9 are open

## Phase 12 tasks (brief §6 Phase 12)
- [x] 12.1 pino logging with redaction (keys at any depth, identifier patterns in text), request lines by route template, Morgan / Winston removed — `logging.test.ts` (6)
- [x] 12.2 Metrics (prom-client on an internal port; RED by route template, DB latency, auth / authz / consent denials, break-glass, uploads, Rx gates, AI; worker: queues, DLQ, outbox, audit-seal lag, chain verify, WAL) — `observability.test.js`
- [x] 12.3 Grafana dashboards (Engineering, Hospital ops), generated by `scripts/observability/dashboards.mjs`, in `compose.observability.yml`
- [x] 12.4 Alerts (`infra/observability/alerts.yml`: the brief's list + NTP), Alertmanager e-mail via Mailpit in the lab; backup age from the pgBackRest scheduler; `mv_monitor` role
- [x] 12.5 OpenTelemetry tracing to Tempo (HTTP, Express, Prisma, ioredis, worker job spans), URLs dropped before export — `observability.test.js`
- [x] 12.6 Edge: Caddy + Coraza CRS + rate limit, TLS, HSTS / headers, Permissions-Policy camera only on `/consult/*`, size limits per path (API too)
- [x] 12.7 Workflows: ci (+ migration drift, destructive detector, OpenAPI diff), security, e2e, load, release (cosign, SBOM, staging, production behind reviewers) — actionlint clean; not yet run on GitHub
- [x] 12.8 Runbooks: incident response (CERT-In 6 h), deploy / rollback, key rotation, break-glass review, downtime / paper fallback
- [x] 12.9 Time sync (NIC / NPL NTP) and 180-day log retention (Loki, Alloy) — `docs/runbooks/time-and-log-retention.md`
- [ ] 12.10 Gate 12 — dashboards, synthetic 5xx → alert, ZAP 0 high / medium, Trivy 0 critical all pass ([report](../validation/reports/phase12-gate.md)); blocked on a human: workflows green needs the branch on GitHub

## Phase 13 tasks (brief §6 Phase 13)
- [x] 13.1 Nurse vitals outside an encounter (the journey needed the feature) — `vitals.test.ts`
- [x] 13.2 New journeys: patient end to end, hospital operations, two-browser teleconsult, keyboard-only — `e2e/{patient-journey,hospital-ops,teleconsult,keyboard}.spec.mjs`; found N-75 to N-78
- [x] 13.3 Full E2E with HTML report (V1, V11): 66 of 66 on the production web build at `ac33c92`, AI journey answered by the local stub; found N-79, N-80, N-81
- [x] 13.4 V6 contention: five scenarios pass on two replicas
- [x] 13.5 V7 OPD surge at the full mix: 1,050 VUs, p95 read 653 ms, p95 write 998 ms, 0 errors; found N-72, N-73, N-74
- [ ] 13.6 Soak: 30 % for 4 h (brief) — **7 of 8 checks met, not passed.** Run 2 (2026-11-26 01:24–05:29 IST, 315 VUs, 4.09 h, no sleep): p95 read 39 ms, write 68 ms, errors 0.000 % of 1,663,302, seal peak 37 s, 0 restarts, API p95 drift 46 → 49 ms — but the memory check failed: worker-2 334 → 470 MiB (×1.41 > 1.25). Prometheus shows warm-up, not a leak (JS heap flat 47–70 MiB; RSS reached the other worker's ~510 MiB plateau in hour 1, ended at 443): `reports/raw/v7-soak-2026-11-25.md` + `-memory.md`; FINDINGS N-91 asks the owner to decide the check. Run 1 (2026-11-25) was void: the laptop slept twice (the guard's wake lock never took — PS 5.1 parsed 0x80000001 as a negative Int32), 108 of 165 staff sessions idled out → 48.4 % refused, seal peak 1749 s; its report was overwritten by run 2 (same UTC date) — numbers kept here and in N-91
- [x] 13.7 V8 dependency-kill drills pass with probes that test what they claim; found N-69, N-71
- [x] 13.8 V9 restore drill on the final images: RTO 576 s on 1.8 GB, restored audit chains verified
- [x] 13.9 V10 "who opened chart X" and all chains on 1.56 M rows
- [ ] 13.10 V2, V4, V5, V12 evidence — `scripts/validation/test-report.mjs` at `532565a`: V2, V4, V5 ✅ (749 tests); V12 ❌ for want of a client build in that run (deployed bundle passes) — rerun with a build present
- [x] 13.11 V3 scans at `532565a`: tree, npm audit (one new advisory documented), Semgrep pass; history fails until the human-run purge
- [x] 13.12 `docs/validation/TRL4_EVIDENCE.md` (12 of 13 on 2026-11-25; was 11) and [phase13-gate.md](../validation/reports/phase13-gate.md)

## Phase 14 tasks (brief §6 Phase 14)
- [x] 14.1 §10 document set (AGENTS, CLAUDE, README, STATUS, ARCHITECTURE, DECISIONS, modules, clinical, generated, runbooks) — `03ad75f`, kept current every phase
- [x] 14.2 Superseded documents in `docs/archive/2026-10/` with the SUPERSEDED header
- [x] 14.3 Generated docs regenerated; `npm run docs:check` passes
- [x] 14.4 Final STATUS (TRL statement with date and SHA) and the programme summary — [phase14-gate.md](../validation/reports/phase14-gate.md); the PR series waits for the branch to be pushed

## Carried into Phase 8+
- Operational boards (reception appointments, ward beds, pharmacy ledger) are tenant-scoped only; review per-patient consent filtering — Phase 12 (STATUS open item 2)
- login_history archival (DB-3) — Phase 12
- Handwritten / e-pen prescriptions with structured items; §7.0.16 right-hand Rx/documents column — Phase 10 (STATUS open item 8)
- Unicode font for generated PDFs (Hindi) — Phase 10 patient outputs (STATUS open item 6)
- Accessibility lint backlog (3, from 95 on 2026-11-25; E2E + axe rerun pending) and remaining patient-screen translations — STATUS open items 3–4

## Next session starts with
Read AGENTS.md and this file. The 2026-11-25 work is committed (57fc2ec, a02c79a, 66e312a and the docs commit after them).
The commit hook runs again: lint-staged now calls `node node_modules/eslint/bin/eslint.js` (and prettier) directly, because
the `.cmd` shims under this path with a space were started with caret-escaped arguments (`^^^"…^^^"`) that the host's
security software suspended. Next: the owner's decision on the soak's memory-drift check (FINDINGS N-91) — rerun the
soak after a warm-up, or rebaseline the check on hour 2 / the JS heap — then the human items below. For a soak, keep
the laptop on mains: the guard in the session notes turns AC sleep off for the run and restores it. Dev and test stacks
share a network name: one at a time. A client build lives in `.next-build`: run the test report as
`NEXT_DIST_DIR=.next-build node scripts/validation/test-report.mjs`.

## Blockers needing a human
- Rotate every credential in [secrets-rotation.md](../runbooks/secrets-rotation.md) (Pinata first) — §4.1
- Run [purge-history.md](../../scripts/security/purge-history.md) after rotation — §4.2
- Review Pinata activity logs + any internet exposure of past deployments — §4.3
- Gate 12 "all workflows green": `release/trl4` was pushed on 2026-11-30 (owner's request; the 184 new commits were scanned with gitleaks first: one stale, already-rotated dev `POSTGRES_PASSWORD` in an old compose file). Check the Actions runs on GitHub; merging into `main` is the owner's pull-request decision
- Decide the soak's memory-drift check (N-91): worker warm-up in the first-hour baseline
- Decide whether a medication reminder missed during an outage should be sent late (N-61, clinical)
- Clinical review: red-flag rules and labels (11.6), embedder training pairs (11.9), the patient dose rule's over-blocking (N-56)
- Lab host: the commit-hook block is worked around (lint-staged calls node directly, 2026-11-26); the security software still suspends caret-escaped `cmd.exe` lines. Docker's disk moved to E: on 2026-11-25 (C: 74 GB free; E: about 13 GB free); RAM stays tight under the test stack
