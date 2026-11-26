# Status

**TRL statement (2026-11-25, on `f93d615` plus uncommitted work — see PROGRESS):** TRL 4 is not claimed. The
lab campaign (Phase 13) met 12 of the 13 validation items on synthetic data
([TRL4_EVIDENCE](validation/TRL4_EVIDENCE.md)); V3 fails on git history until the human-run purge, the 4-hour
soak met 7 of its 8 checks (memory drift on worker warm-up, FINDINGS N-91), and Gates 11 and 12 each wait on a human item. Remediated
from the audited prototype (NO-GO, 18/100) under [the implementation brief](agent/IMPLEMENTATION_BRIEF.md).
Not certified; not production-ready.
Phase tracking: [status/PROGRESS.md](status/PROGRESS.md) · findings: [status/FINDINGS.md](status/FINDINGS.md).

## Module status

| Area | State | Evidence |
|---|---|---|
| Emergency containment (registration, admin backdoor, OTP logs, secrets; public-gateway uploads stopped) | ✅ | [phase0-gate](validation/reports/phase0-gate.md) |
| Toolchain: workspaces, Node 24, TS, ESLint ratchet, Vitest, CI | ✅ (CI not yet run on GitHub) | [phase1-gate](validation/reports/phase1-gate.md) |
| Data foundation: migrations, tenancy, paise, RLS, roles, audit tables, backups | ✅ (API runs as mv_app since Phase 4) | [phase2-gate](validation/reports/phase2-gate.md) |
| Platform: Prisma 6, Express 5, PostgreSQL 17, Valkey 8, Next 15 / React 19 | ✅ upgraded | e2e smoke 19/19 |
| Authentication (server sessions, CSRF, one-time codes on a new device, step-up, invites; nothing in web storage). Staff second step is an e-mailed code since 2026-11-25 (authenticator app removed, DECISIONS) | ✅ | Phase 3 — [gate](validation/reports/phase3-gate.md) |
| Authorization / tenancy (policy on every route, DB-resolved tenant, RLS per request) | ✅ | Phase 4 — [gate](validation/reports/phase4-gate.md) |
| Consent (record-level, append-only), access audit (hash-chained), break-glass | ✅ | Phase 4 — [gate](validation/reports/phase4-gate.md) |
| API correctness (strict validation on every route, one transaction per request, outbox, idempotency, contention-safe) | ✅ | Phase 5 — [gate](validation/reports/phase5-gate.md) |
| File storage: encrypted PostgreSQL store (per-file keys, virus scan, metadata stripped), clinical documents and photographs, erasure requests; legacy gateway and ledger retired | ✅ | Phase 6 — [gate](validation/reports/phase6-gate.md) |
| Runtime: BullMQ worker, 2+ API replicas, teleconsult across replicas, health/readiness, graceful shutdown, hardened images | ✅ | Phase 7 — [gate](validation/reports/phase7-gate.md) |
| Web foundation: design system, typed query layer, identity banner, in-page Rx drawer, encrypted autosave + offline queue, confirmations, CSP nonce, en/hi patient text (partial), per-route JS budget | ✅ (see open items 3–4) | Phase 8 — [gate](validation/reports/phase8-gate.md) |
| Clinical platform core: clinical-core package (field engine, calculators, units, dental notation), encounters with sealed signed versions and amendments, five-gate prescription engine with persisted overrides, generated PDFs, timeline, search, GENERAL encounter screen | ✅ (see open items 6–8) | Phase 9 — [gate](validation/reports/phase9-gate.md) |
| Nutrition & Dietetics workspace: intake with 24-h recall and Indian dietary pattern, computed analysis, versioned diet plans with safety guards and eating-concern lockout, Hindi plan PDF, patient plan view and weight log | ✅ (see 10a deviations) | Phase 10a — [gate](validation/reports/phase10a-gate.md) |
| Independent (solo) practice registration: public application, platform approval that also verifies the doctor, practice-owner administration (profile, non-clinician staff; never clinicians) | ✅ | Phase 10 task 10.P — [gate](validation/reports/phase10p-gate.md) |
| Physiotherapy & Rehabilitation workspace: body chart (diagram engine), ROM/MMT tables, precautions carried to every session, red-flag publish block, precaution-vs-exercise checks, versioned exercise plans + PDF, progress trends, patient home programme with adherence | ✅ (see 10b deviations) | Phase 10b — [gate](validation/reports/phase10b-gate.md) |
| Clinical Psychology / Counselling workspace: licence-gated instrument registry, server-scored measures, deterministic risk workflow (safety plan before sign-off), encrypted author-only process notes, versioned therapy and safety plans, outcomes with reliable change, client page with Tele-MANAS | ✅ (see 10c deviations) | Phase 10c — [gate](validation/reports/phase10c-gate.md) |
| Dermatology workspace: body map with insets (genital view opened deliberately), lesion records stable across visits, scores by diagnosis context, per-lesion photographs with two-date comparison and genital media consent, Dermatology Rx (application sites, isotretinoin gate, PDF), patient skin page with application map and hives diary | ✅ (see 10d deviations) | Phase 10d — [gate](validation/reports/phase10d-gate.md) |
| Dentistry workspace: odontogram as the versioned record (compare versions, FDI / Universal / Palmer, radiographs per tooth), periodontal chart with fast entry and suggested stage / grade, procedures with the local-anaesthetic hard stop, space-infection and medical-risk banners, habit-driven oral cancer / OSMF screen, Dental Rx, patient dental page | ✅ (see 10e deviations) | Phase 10e — [gate](validation/reports/phase10e-gate.md) |
| Doctor onboarding and workspace routing: first-login wizard (controlled specialty, the workspace it opens, signature and documents through the file store), hospital verification with the profession / workspace check, unverified doctors refused clinical work, specialty endpoints bound to the doctor's workspace, platform-edited specialty → workspace map; hospital application documents | ✅ (see 10f deviations) | Phase 10f — [gate](validation/reports/phase10f-gate.md) |
| AI-Vaidya hardening: service behind the API (signed internal tokens, consent and context decided by the API, `ai_audit` per request), de-identification and residency, per-user caches, text-to-SQL guard, safety filter, degraded mode, clinical boundary, deadline and daily caps, retrieval in a worker thread, filters on every path | ⏳ Gate 11 run 2026-10-25: every code check passes (AI burst 26/26, canaries, cache probe, SQL corpus 42); not passed — emergency detection 0.455 on unseen wording and retrieval recall below its floor need clinical review | [phase11-gate](validation/reports/phase11-gate.md) |
| Observability, edge, CI/CD: redacted JSON logs, Prometheus metrics, Grafana dashboards, alerts, traces, 180-day logs; Caddy edge with WAF, TLS and size limits; security / e2e / load / release workflows; runbooks | ⏳ Gate 12 run 2026-11-04: dashboards, 5xx burst → alert, ZAP 0 high / medium, Trivy 0 critical; workflows not yet run on GitHub | [phase12-gate](validation/reports/phase12-gate.md) |
| Terminology importers: ICD-10, LOINC, SNOMED CT release files | ✅ built; no code system loaded (the files are human-supplied) | `terminology-import.test.ts` |
| TRL-4 validation: E2E journeys and accessibility, adversarial, clinical golden and safety, contention, OPD surge on 2 replicas, dependency kills, restore, audit at 1.56 M rows | ⏳ 12 of 13 met 2026-11-25; soak run 2026-11-26: 7 of 8 checks (memory-drift check failed on worker warm-up, N-91); V3 (history) open | [phase13-gate](validation/reports/phase13-gate.md) |

## Validation summary

One line per item, with its report and commit: [TRL4_EVIDENCE](validation/TRL4_EVIDENCE.md), generated from the newest report of each kind.
2026-11-24: V1, V2, V4–V11, V13 ✅; V3 ❌ (12 secrets in two pre-programme commits, purge is human-run); V12 ❌ (generated run had no client build; [deployed bundle passes](validation/reports/raw/bundle-secrets-2026-11-24.txt)).

## Open items (prioritised)

1. The 4-hour soak (30 % load, 315 VUs) ran on 2026-11-26 with Docker's disk on E:: 0 errors in 1.66 M requests, p95 read 39 ms / write 68 ms, seal lag ≤ 37 s, no restarts, no latency drift. It is not passed: its memory-drift check failed on one worker (×1.41 against ×1.25); Prometheus shows warm-up with a flat JS heap, not a leak, but the check is not redefined after the fact (FINDINGS N-91, owner decision).
2. V12's evidence report must be regenerated with a client build present (`node scripts/validation/test-report.mjs`); the bundle from the deployed image passes the check.
3. A medication reminder due while the database is unreachable is never sent, and no later tick catches up (N-61). Whether a late reminder is safer than none is a clinical decision; the runbook records the window for the hospital meanwhile.
4. AI-Vaidya's deterministic emergency detection catches only 45.5 % of emergencies worded in ways it was not tuned on (held-out set; development set 100 %), below the 0.95 target; the model's escalation layer is unmeasured (it needs provider quota, which the user has not approved) and the rules await clinical review (B-44) — Phase 11.6.
5. AI-Vaidya's knowledge base is clean and re-embedded, but retrieval recall@5 on the golden set fell to 65.3 % (floor 75 %): the fine-tuned embedder was trained on the old, fragment-laden text and must be retrained after a clinician reviews the training pairs (D-5, Phase 11.9). The patient portal's dose rule also refuses some non-medicine questions ("how much water should I drink") (N-56). Nurses and pharmacists use the general (patient) tier without any patient's context — the matrix's doctor-lite and drug-information tiers are not built.
6. AI-Vaidya de-identifies everything before it leaves the service, but a name typed without a title that the API does not know (e.g. a relative) is not detected (no NER, B-14 remainder); documents cannot be analysed until a provider hosted in India is configured — Phase 11 follow-up.
7. Operational boards (reception, wards, pharmacy) are tenant-scoped, not filtered by each patient's consent — Phase 7 review.
8. 133 legacy lint violations remain in the suppression ratchet (was 396), 3 of them accessibility: `autoFocus` in a just-opened dialog and on the OTP step (by design), and live call video without captions. The 2026-11-25 accessibility changes (labels, groups, Escape, keyboard-operable controls, the two comboboxes) await the E2E and axe rerun. The shared legacy `Modal` (billing, lab, appointment details) is now on Radix with the overlays (focus trap, inert background, focus returned to the opener); the platform admin's own dialogs (audit-log detail, doctor and hospital details, approve / reject, team) moved too (`ModalShell`). Dropdowns, slide-over sidebars and the home page's sign-in chooser still close through `useEscape`. The admin appointments screen shows counts only, so its appointment-details dialog cannot be opened and is unused code.
9. Patient-portal translation (Hindi) covers navigation, consent control, access log, erasure requests and the language switch; each workspace's patient page (10a–10e) is en/hi too; the older patient screens are still English-only, and the Hindi text is a draft pending a human translator (§4.8) — not yet scheduled after Phase 10.
10. Doctors' workspaces are enforced in the encounter flow, its documents and the specialty APIs (server-side), but the doctor dashboard and sidebar are shared by every workspace (with a workspace badge) rather than one dashboard per workspace; HPR ID and council numbers are recorded and checked by the hospital from the uploaded documents, not verified against the registries (HPR linkage is deferred, §3.8) — Phase 10f deviations.
11. Generated PDFs embed a Devanagari font (Hindi prints correctly; copied text from the PDF can come out in visual order). Scripts other than Latin-1 and Devanagari still print as "?". Hindi labels are a draft awaiting a human translator (§4.8).
12. Interaction screening is limited to the audit-named pairs (curated provider, pending clinical review); brand → ingredient matching, dose-range data, Beers and QT lists need the human-supplied drug files (§4.5). Diagnosis coding needs the ICD-10/SNOMED import (§4) — until then clinicians record an uncoded reason.
13. Not yet built from the Phase 9 list: handwritten / e-pen prescriptions with structured items (the drawer still refuses handwritten mode), the right-hand Rx/documents column of §7.0.16 (the prescription is in the Decide step) — not built in Phase 10 (10a–10f did not include them); needs scheduling. (The diagram engine shipped with the physio body chart in 10b.)

## Deferred (brief §3.8)

ABDM M1–M3, FHIR/HL7, HIP/HIU, HFR/HPR linkage; Aadhaar eSign / DSC; native mobile; App Router;
pgvector RAG store; WebAuthn; MPI merge; ambient voice scribe; IoT monitoring; non-core specialties.

## Needs a human (brief §4)

- Rotate every credential in [runbooks/secrets-rotation.md](runbooks/secrets-rotation.md); then run the
  [history purge](../scripts/security/purge-history.md). Review the retired document gateway account's activity logs, then close it.
- Terminology files (ICD-10, SNOMED CT India, LOINC); licensed drug-interaction database.
- Instrument licences; clinical review of formulas, LA limits and patient templates; Hindi translations.
- Production hosting in India, backups bucket, TLS domain, on-call, CERT-In contact, DPO.
- Independent penetration test; NABH/ABDM certification; CDSCO assessment of AI-Vaidya.
