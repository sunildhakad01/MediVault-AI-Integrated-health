# Progress — current: Phase 11, Task 11.14 ▶ (11.6, 11.9 open)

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
| 11 AI-Vaidya hardening | ⏳ 11.1–11.5 ✅ · 11.6 open · 11.7–11.8 ✅ · 11.9 open (embedder retrain) · 11.10–11.13 ✅ · 11.14 ▶ | — |
| 12 Observability, edge, CI/CD | ⏳ | — |
| 13 TRL-4 validation | ⏳ | — |
| 14 Docs & hand-over | ⏳ | — |

## Phase 1 tasks
- [x] 1.1 Root npm workspaces, `.nvmrc`, tsconfig.base, ESLint (+ suppression ratchet), Prettier, knip, commitlint, Husky
- [x] 1.2 Upgrades: Node 24 → Prisma 6 → Express 5 → PG 17 → Valkey 8 → Next 15 / React 19 → Vitest
- [x] 1.3 `platform/config` zod env schema, `*_FILE` secrets, `npm run env:example`
- [x] 1.4 Compose split (base/dev/prod/gpu + retired Fabric), healthchecks, embedding service (`--profile ai`)
- [x] 1.5 `npm run docs:gen` / `docs:check`; permission matrix as data
- [x] 1.6 CI `.github/workflows/ci.yml`
- [x] 1.7 `verify:quick` / `verify:full`

## Phase 2 tasks
- [x] 2.1 Baseline: migration history reproduces the schema (integration test); `db push` banned in CI
- [x] 2.2 Schema refactor — 15 migrations (tenancy, identity, dates, paise, integrity, constraints, indexes, audit, versioning, platform tables)
- [x] 2.3 Database roles + login tooling
- [x] 2.4 RLS + `$withContext` extension + worker-only system context
- [x] 2.5 Per-role timeouts, connection budget (`docs/modules/platform-db.md`)
- [x] 2.6 pgBackRest + S3 repository, restore drill PASS (RTO 15 s)
- [x] 2.7 `seed:dev`, `seed:load`, EXPLAIN plans

## Phase 3 tasks
- [x] 3.1 Single `role` enum (§8.1, 10 roles) replacing `userType` + `User.role`; data migration
- [x] 3.2 Opaque server sessions (`__Host-mv_sid`, Postgres + Valkey read-through, no fail-open), CSRF double-submit
- [x] 3.3 argon2id passwords for staff (breached-list check), 6-digit patient PINs, bcrypt → argon2 rehash
- [x] 3.4 TOTP MFA (mandatory admins/doctors), recovery codes, step-up re-auth
- [x] 3.5 Timeouts (staff 5 min lock / 15 min idle / 12 h; patients 30 min / 7 d), rotation, revoke-all
- [x] 3.6 Login rate limits + lockout, LoginHistory/device rows, `admin:bootstrap` CLI, staff invites
- [x] 3.7 Web: AuthContext on `/auth/me`, nothing in web storage, idle-lock overlay, re-auth modal

## Phase 4 tasks
- [x] 4.1 Policy engine + permission matrix + resource resolvers
- [x] 4.2 Route builder; boot fails for routes without a policy; public routes justified
- [x] 4.3 Tenancy middleware replacing every `req.params.hospitalId` trust (B-05)
- [x] 4.4 Record-level consent engine (B-06)
- [x] 4.5 Access audit in the same transaction (B-21), `audit.seal` worker, `audit:verify`
- [x] 4.6 Admin audit with before/after
- [x] 4.7 Break-glass (§3.4)
- [x] 4.8 "Who accessed my record"
- [x] 4.9 Adversarial suite generated from the route registry

## Phase 5 tasks
- [x] 5.1 Modules under `modules/<domain>` on the route builder, TS, `/api/v1` — config, announcements, availability, ratings, beds, consultations, staff, invoices/payments, platform revenue, prescriptions, lab, records, consents, claims, pharmacy, appointments, doctors, patients, notifications, hospitals, platform administration; Fabric-era wallet pages and the `/api/contracts` routes retired; every route validates its input (auth flow via `policy({ input })`)
- [x] Infrastructure: `route()` builder, error envelope + UUIDv7 ids, Valkey rate tiers, outbox + worker drain, idempotency keys, OpenAPI generator (`4583075`, tests/integration/api-correctness.test.ts)
- [x] 5.2 Validation on 100 % of inputs (0 of 188 unvalidated, adversarial › validation count); 5.3 output schemas (builder routes); 5.4 error envelope + request ids
- [x] Gate 5 lint: `no-empty` + no-restricted-syntax bans swallowing `.catch` handlers and success toasts in `catch`
- [x] 5.5 Transactions + outbox; 5.6 idempotency keys; 5.7 concurrency fixes — V6: 200 bookings on 10 slots → 10, 50 admits → 1, double payment → 1, double prescription → 1
- [x] 5.8 Pagination; 5.9 rate limiting on Valkey (per-IP ceiling + per-session default + tiers); 5.10 outbound timeouts; 5.11 notifications by user id (outbox everywhere except the retired Fabric queue)
- [x] 5.12 Missing routes — route diff 0, enforced in CI (`npm run routes:diff`); 5.13 duplicate-patient detection; 5.14 OpenAPI 3.1

## Phase 6 tasks
- [x] 6.1 Legacy gateway pointers — `legacy:export-ipfs` (`--relink` with a rotated token) + guarded drop; unlinked records flagged "being migrated" ([runbook](../runbooks/legacy-documents.md))
- [x] 6.2 Encrypted file store `platform/files` (sniff, ClamAV fail-closed, EXIF strip, per-file keys, append-only chunks, audited downloads); record and lab-report uploads live; `keys:rotate`
- [x] 6.3 `ClinicalDocument` / `ClinicalImage` (§7.2 metadata, thumbnail, show-to-patient flag)
- [x] 6.4 `ErasureRequest` — patient asks, hospital admin decides against retention (named basis), nothing deleted automatically
- [x] 6.5 Fabric retirement ([runbook](../runbooks/fabric-retirement.md))

## Phase 7 tasks
- [x] 7.1 Worker on BullMQ (audit-seal, outbox, reminders, maintenance; schedulers upserted once; dead-letter; outbox dedupe keys; retention pruning)
- [x] 7.2 No schedulers in the API process
- [x] 7.3 Socket.IO Valkey adapter, room state in Valkey, server-chosen initiator, TURN credentials + coturn; client cleanup, reconnect, audio-only
- [x] 7.4 Notes panel above the call phases
- [x] 7.5 `/health/live`, `/health/ready`
- [x] 7.6 Graceful shutdown (API + worker)
- [x] 7.7 Containers: pinned digests, non-root prod stages, limits, grace periods ([runtime notes](../modules/platform-runtime.md))

## Phase 8 tasks (brief §6 Phase 8 — frontend foundation and UX safety)
- [x] 8.1 Design system (`components/ui`: Radix dialogs/tabs, choice controls, combobox, data table, states; web Vitest)
- [x] 8.3 TanStack Query data layer (`lib/api`: types generated from the contract into `packages/contracts/api.d.ts`, patient-keyed queries)
- [x] 8.8 Error boundary (app + route, Sentry optional) · 8.12 CSP nonce middleware + headers + `npm run bundle:secrets`
- [x] 8.4 Patient identity banner (`components/clinical/PatientBanner.tsx`, allergy tri-state column) · 8.5 Rx drawer in-page; `/doctor/prescribe` removed
- [x] 8.6 autosave & drafts · 8.7 offline queue (`lib/offline/`; per-session draft key sealed in `auth_sessions`)
- [x] 8.2 Accessibility (axe crawl 66 screens → 0 serious/critical; AA colour tokens; labelled controls) · 8.9 in-app confirmations naming the subject
- [x] 8.10 per-route first-load JS ≤ 250 KB gz (`npm run bundle:budget`, CI) · 8.11 next-intl en/hi (patient shell, consents, access log, erasure; rest → Phase 10)
- [x] Erasure request screens (patient + hospital admin)

## Phase 9 tasks (brief §6 Phase 9 — clinical platform core)
- [x] 9.1 `packages/clinical-core`: field registry types, obligation evaluator, value validation, units, calculators with golden tests (100 % branches on `calc/**`), dental notation, GENERAL encounter form
- [x] 9.2 DB models: encounters, sections, diagnoses, observations, allergies + reviews, external meds, Rx items + overrides, follow-ups; sealed versions; RLS (`clinical-core.test.ts`, 12)
- [x] 9.3 Encounter API: create from appointment, draft (versioned), allergy/medication confirmation, sign (step-up + obligations + codes + contentHash + seal), amend → v n+1, versions with per-field diff, patient summary (`encounters.test.ts`, 10)
- [x] 9.4 Prescription engine: structured drafts, five gates (`rx.test.ts`), persisted overrides, medication list (platform Rx + reconciled external + patient-reported), drawer allergy review (`prescription-engine.test.ts`, 5). Handwritten upload with structured items: with the encounter UI (9.7)
- [x] 9.5 Documents: General Rx + Encounter Summary rendered in the worker, encrypted, versioned, hashed; patient lists/downloads (`documents.test.ts`, 4; `documents-pdf.test.ts`, 4). Specialty templates (Derm/Dental Rx, Diet, Rehab, Psychology plan/report) with their workspaces in Phase 10
- [x] 9.6 Patient timeline (per-category consent, psychology redaction, cursor paging) and search (MRN / phone / ABHA / date / ICD-10 / name / workspace; tenant + consent; audited) — `timeline-search.test.ts` (7), `search-classify.test.ts` (2). Plan-type search with the plans in Phase 10
- [x] 9.7 UI building blocks (FieldRenderer, Obligation/Provenance badges, CarriedValue, ComputedValue, CodedSearch, diagnosis editor, PrescriptionBuilder, SignPanel, VersionHistory, PatientTimeline, resume list) + GENERAL encounter screen; `/terminology/search` (`clinical-fields.test.tsx`, 5). Diagram engine with its first consumer in Phase 10
- [x] 9.8 Gate 9 E2E (`e2e/encounter.spec.mjs`, 4 incl. axe on the new screens) + [report](../validation/reports/phase9-gate.md)

## Phase 10 tasks (brief §6 Phase 10, §7.1–7.5; order 10a → 10f)
- [x] 10a Nutrition & Dietetics workspace (§7.1): NUTRITION form, computed analysis, versioned diet plans with safety guards and eating-concern lockout, Hindi plan PDF, patient diet-plan page + weight log (`nutrition-*.test.ts`, `e2e/nutrition.spec.mjs`) — [gate](../validation/reports/phase10a-gate.md)
- [x] 10b Physiotherapy & Rehabilitation (§7.5): diagram engine (body chart), `rows` values, PHYSIOTHERAPY form, precautions carried to sessions, red-flag publish block, precaution-vs-exercise checks, versioned exercise plans + PDF, progress trends, patient home programme with P4 adherence (`physio*.test.ts`, `e2e/physio.spec.mjs`) — [gate](../validation/reports/phase10b-gate.md)
- [x] 10c Clinical Psychology / Counselling (§7.4): instrument registry (licence-gated, no item wording), server-scored administrations, deterministic risk workflow with the safety-plan sign gate, isolated encrypted process notes, versioned therapy and safety plans, outcomes with reliable change, client page with crisis line (`psych*.test.ts`, `e2e/psych.spec.mjs`) — [gate](../validation/reports/phase10c-gate.md)
- [x] 10d Dermatology (§7.2): body map with insets (genital view opened deliberately), lesion records stable across visits with history, score grids by diagnosis context (PASI / EASI / SCORAD / BSA / IHS4 / SALT / NAPSI / VASI / MASI), photographs per lesion with two-date comparison and genital media consent, Dermatology Rx template (application sites, taper, isotretinoin gate, snapshot, PDF), patient skin page with application map and UAS7 diary (`derm*.test.ts`, `e2e/derm.spec.mjs`) — [gate](../validation/reports/phase10d-gate.md)
- [x] 10e Dentistry (§7.3): odontogram as the versioned record (N+1 never mutates N; diff; notation choice; radiographs per tooth), periodontal chart with fast entry and live P2 stage / grade suggestions, procedures with the visit LA hard stop, history banners and the habit-driven OSMF screen, Dental Rx template + PDF, patient dental page (`dental*.test.ts`, `e2e/dental.spec.mjs`) — [gate](../validation/reports/phase10e-gate.md)
- [x] 10f Doctor registration → workspace routing (§7.0.1): first-login onboarding wizard (controlled specialty and the workspace it opens, signature and documents through the file store), hospital verification (submitted onboarding, profession / workspace consistency, step-up, audited), unverified doctors refused clinical work (`DOCTOR_NOT_VERIFIED`), specialty actions bound to the workspace (`WORKSPACE_MISMATCH`), platform-edited `specialty_workspace_map` with unmapped specialties listed; application documents for doctors and hospitals (N-32) (`onboarding-api.test.ts`, `workspace.test.ts`, `onboarding-controls.test.tsx`, `e2e/onboarding.spec.mjs`) — [gate](../validation/reports/phase10f-gate.md)
- [x] 10.P Independent (solo) practice registration — added 2026-10-06 at the user's request (decision 2026-10-06):
  - [x] public "Register my independent practice" form (from *Joining as a doctor*) → pending practice (tenant kind `INDEPENDENT_PRACTICE`, owned by the doctor) + pending doctor (council registration mandatory, profession from qualification) + doctor invitation; platform admins notified
  - [x] platform approval of the practice verifies and activates its doctor; rejection rejects both; resubmission returns both to review; the doctor's own approve/reject is refused (`DECIDE_PRACTICE`)
  - [x] practice-owner rights: profile, departments/lab catalogue, non-clinician staff and their invitations, resubmission — own practice only, fresh step-up; never clinician management (new `clinician.manage` action) or their own profession type
  - [x] doctor portal "My practice" (status, resubmit, staff); admin console marks practices
  - [x] evidence: `practice-api.test.ts` (7), engine unit tests (4), `e2e/practice.spec.mjs` (4) — [gate](../validation/reports/phase10p-gate.md)

## Phase 11 tasks (brief §6 Phase 11)
- [x] 11.1 Move `ai_vaidya` → `services/ai-vaidya`; `POST /api/v1/ai/query` through the API (tier from the role, patient scope + per-category consent, context built under RLS, 60-s Ed25519 token bound to the body, `ai_audit` per request); Next.js AI routes removed; compose service — `ai-api.test.ts` (8), `internal_token.test.ts` (7), `e2e/ai-vaidya.spec.mjs`
- [x] 11.2 De-identification at the service boundary (API-listed identifiers + patterns, dates relative, history per turn, re-identified answers); provider residency; no documents to `NON_IN` providers — `outbound_canary.test.ts` (4), `deidentify.test.ts` (4), `ai-api.test.ts`; untitled unknown names not detected (B-14 remainder)
- [x] 11.3 Caches after consent, keyed by actor, never with patient context or anything personal (PHI check before every write), hit telemetry (B-16, D-6) — `caches.test.ts` (4)
- [x] 11.4 Text-to-SQL parsed (libpg-query) and confined to `aikosh_*`, allow-listed nodes / functions, aggregate-only with small-cell suppression, mv_ai_ro READ ONLY 3 s (B-15, D-4) — `sql_guard.test.ts` (attack corpus 42), `aikosh-sql.test.ts` (3)
- [x] 11.5 Conversation history: user / assistant only, last 10 turns × 2,000 characters, sanitised, de-identified, injection checked on every turn (F-AI-3) — `history.test.ts` (2)
- [ ] 11.6 Emergency detection + `redflags.jsonl` (≥ 200 cases, sensitivity ≥ 0.95) (F-AI-4, B-44) ▶ — deterministic layer done (`core/red_flags.js`, `redflags.test.ts`): development set 330 cases 1.0 / 1.0, held-out 58 cases **sensitivity 0.455** / specificity 1.0 → target not met on unseen wording; LLM escalation layer not measured (needs live provider calls); clinical review of rules and labels pending
- [x] 11.7 Safety filter judges, never rewrites: regenerate once with the broken rules, else a fixed refusal; the formatted text is re-checked (F-AI-5, B-45) — `safety.test.ts` (4)
- [x] 11.8 Degraded mode through the same output controls and audit; no fallback into another vector space — retrieval off with a notice (B-47, B-48) — `degraded.test.ts` (4)
- [ ] 11.9 Intent policy, model probe, corpus cleanup, provenance tag (D-1, D-2, D-5, D-7) — D-1, D-2, D-7 fixed (`intent_policy.test.ts`, 7); corpus cleaned (0 fragments) and the 860 repaired chunks re-embedded 2026-10-24 (`reembed.test.ts`); open: golden-set recall@5 fell to 65.3 % (floor 75 %) because the fine-tuned embedder was trained on the uncleaned text — export pairs from the cleaned corpus, clinician sample review, retrain, re-embed `--all` (`docs/validation/reports/raw/rag-reembed-2026-10-24.md`)
- [x] 11.10 `ai_audit` for every request that reaches the API (refusals included; engine refusals in `access_audit`), de-identified prompt hash, residency, cost when priced, fail closed (B-22, D-3) — `ai-api.test.ts` (10)
- [x] 11.11 Clinical boundary: "AI draft — review before use" panel in the encounter (lazy), insert only by the clinician into a free-text field they choose, provenance `P6_AI_ASSISTED` counted at signing and recorded in the signed content (`_ai_assistance`); AI writes no clinical row and never touches process notes — `encounters.test.ts`, `ai-api.test.ts` (clinical boundary, 2), `ai-draft-panel.test.tsx` (2), `e2e/encounter.spec.mjs`
- [x] 11.12 20 s deadline, cost caps, server-side disclaimer, retrieval off the event loop — AI-9, AI-10, AI-11, AI-12 fixed (`limits.test.ts`, `ai-api.test.ts` › daily caps, `audit-chain.test.ts`, `search_worker.test.ts`)
- [x] 11.13 Alternate retrieval paths honour audience + patient filters — AI-13 fixed (`retrieval_paths.test.ts`); pgvector path deleted
- [ ] 11.14 Gate 11 (red-flag metrics, de-identification canaries, cross-patient cache probe, text-to-SQL attack corpus, AI burst k6) ▶

## Carried into Phase 8+
- Operational boards (reception appointments, ward beds, pharmacy ledger) are tenant-scoped only; review per-patient consent filtering — Phase 12 (STATUS open item 2)
- Teleconsult media E2E with two browsers (RT-2) — Phase 13; login_history archival (DB-3) — Phase 12
- Handwritten / e-pen prescriptions with structured items; §7.0.16 right-hand Rx/documents column — Phase 10 (STATUS open item 8)
- Unicode font for generated PDFs (Hindi) — Phase 10 patient outputs (STATUS open item 6)
- Accessibility lint backlog (95) and remaining patient-screen translations — STATUS open items 3–4

## Next session starts with
Read AGENTS.md, this file, brief §6 Phase 11 (task 6 onwards) and B-44 in FINDINGS. 11.6 is open: the deterministic red-flag
detector (`services/ai-vaidya/core/red_flags.js`) reaches sensitivity 0.455 on the held-out set (`npm run ai:redflags -w
services/ai-vaidya`), below the 0.95 target. Next options, in order: (1) measure the model's escalation on both sets with live
providers (synthetic sentences only; needs the user's go-ahead for provider quota) and report the combined sensitivity; (2) a
clinician reviews the rules, phrases and labels; (3) only then extend the rules, keeping a fresh held-out set untouched.
11.7–11.8 are done; 11.9: the corpus is cleaned and re-embedded, but the fine-tuned embedder must be retrained on the cleaned text (recall regressed — see the 11.9 row); 11.10–11.11 are done; 11.12 is done (service deadline, server-side disclaimer, daily token/cost caps per user and hospital, corpus search in a worker thread). 11.13 is done (every retrieval path filters alike; pgvector deleted). 11.14 (Gate 11) is next. knip is clean again (the practice page imports its form statically). 11.6 (held-out red-flag sensitivity 0.455, LLM layer unmeasured) and 11.9 (embedder retrain on the cleaned corpus, after clinician review of the pairs) remain open. Without the embedding service (`--profile ai`) answers now say the knowledge base could not be searched. Dev stack: restart the service after edits
(`docker restart medivault-ai-vaidya-1`). `npm run verify:quick`, `npm run test:integration -w backend` (23 suites),
`node backend/scripts/e2e-seed.js && npm run test:e2e`. Encounter page is 244.8 kB of 250.

## Blockers needing a human
- Rotate every credential in [secrets-rotation.md](../runbooks/secrets-rotation.md) (Pinata first) — §4.1
- Run [purge-history.md](../../scripts/security/purge-history.md) after rotation — §4.2
- Review Pinata activity logs + any internet exposure of past deployments — §4.3
- Push `release/trl4` to GitHub so CI runs remotely (no `gh` CLI here; the branch is local only)
