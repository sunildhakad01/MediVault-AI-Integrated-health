# Findings tracker

Source: brief §9 + Phase 0.1 baseline. `FIXED` only with evidence. Detail: [BASELINE.md](../audit/BASELINE.md).

| ID | Title | Phase | Status | Evidence |
|---|---|---|---|---|
| B-01 | Anonymous registration as admin | 0, 3 | FIXED | `phase0.containment.test.js` › B-01 (5 cases); Phase 3 adds invite-only provisioning |
| B-02 | `x-admin-session` header backdoor | 0, 4 | FIXED | `phase0.containment.test.js` › B-02 (4 cases) |
| B-03 | 44 endpoints unauthenticated | 0, 4 | IN_PROGRESS | stop-gap auth + DB-resolved hospital membership; `phase0.containment.test.js` › B-03 (14 cases). Closes with Phase 4 route registry |
| B-04 | Payment forgery endpoint | 5 | OPEN | — |
| B-05 | No tenant binding | 4 | IN_PROGRESS | stop-gap `requireHospitalScope` (backend/src/middlewares/hospitalScope.middleware.js); Phase 4 |
| B-06 | Consent on 4 of ~30 PHI endpoints / record-id bypass | 4 | OPEN | — |
| B-07 | Role guards inert (role not in token) | 3 | OPEN | — |
| B-08 | Pinata credential in browser bundle | 0, 6 | IN_PROGRESS | utils/ipfs.js deleted, env stripped, bundle grep clean (phase0-gate.md); key rotation = human §4.1 |
| B-09 | Next.js auth secret default literal | 0, 3 | FIXED | devAuthStore + legacy server.js deleted; AI verifies via API (ai_vaidya/api/backend_auth.js) |
| B-10 | JWT_SECRET hardcoded fallback | 0, 3 | FIXED | `phase0.containment.test.js` › B-09/B-10 (4 cases incl. boot refusal) |
| B-11 | OTP console.log ×4 | 0 | FIXED | `phase0.containment.test.js` › B-11 OTP log test; SMS fallback no longer logs bodies |
| B-12 | No backup/restore/DR | 2, 13 | OPEN | — |
| B-13 | No migrations directory | 2 | IN_PROGRESS | migrations dir exists (init + 3); baseline + drift check in Phase 2 |
| B-14 | PHI to US LLM endpoints unredacted | 11 | OPEN | — |
| B-15 | Text-to-SQL reads PHI tables | 11 | OPEN | — |
| B-16 | AI caches before consent, not user-keyed | 11 | OPEN | — |
| B-17 | No TLS | 12 | OPEN | — |
| B-18 | Datastore ports published / default creds | 1, 12 | IN_PROGRESS | dev binds 127.0.0.1; prod overlay publishes no datastore ports; Valkey password mandatory (compose.yml); Fabric file retired; TLS in Phase 12 |
| B-19 | NODE_ENV=development in compose | 1, 7 | IN_PROGRESS | compose.prod.yml sets NODE_ENV=production with prod image targets; Phase 7 hardening |
| B-20 | Drug safety: 15 pairs, brand-blind, override unrecorded | 9 (+ human §4.5) | OPEN | — |
| B-21 | No record-access audit log | 2, 4 | OPEN | — |
| B-22 | AI audit persists nothing | 11 | OPEN | — |
| B-23 | Money stored as Float | 2 | OPEN | — |
| B-24 | Cascade deletes destroy clinical history | 2 | OPEN | — |
| B-25 | PHI unencrypted on public IPFS | 6 | IN_PROGRESS | new uploads return 503 UPLOAD_UNAVAILABLE; existing CIDs migrate in Phase 6 |
| B-26 | No idle/session timeout | 3, 8 | OPEN | — |
| B-27 | Logout doesn't revoke; fail-open revocation | 3 | OPEN | — |
| B-28 | One transaction in backend | 5 | OPEN | — |
| B-29 | No idempotency keys | 5 | OPEN | — |
| B-30 | Appointment double-booking | 2, 5 | OPEN | — |
| B-31 | Bed admit/discharge race | 2, 5 | OPEN | — |
| B-32 | Pharmacy stock absolute write | 5 | OPEN | — |
| B-33 | Five indexes | 2 | OPEN | — |
| B-34 | Rate limiting on 2/21 modules, in-process | 5 | OPEN | — |
| B-35 | 3.1 % schema validation | 5 | OPEN | — |
| B-36 | Cannot run 2 replicas (5 blockers) | 7 | OPEN | — |
| B-37 | No observability | 12 | OPEN | — |
| B-38 | No CI/CD, no staging | 1, 12 | IN_PROGRESS | .github/workflows/ci.yml (lint, typecheck, knip, tests, build, docs:check, gitleaks); verify:full passes locally; staging/CD in Phase 12 |
| B-39 | Consent re-grant erases revocation history | 2, 4 | OPEN | — |
| B-40 | Success toast after failed save | 5, 8 | OPEN | — |
| B-41 | Six pages call non-existent routes | 5 | OPEN | — |
| B-42 | No patient identity banner; one-click destructive actions | 8 | OPEN | — |
| B-43 | No autosave / unsaved-change guard | 8 | OPEN | — |
| B-44 | Emergency detection is substring matching | 11 | OPEN | — |
| B-45 | Safety filter destroys meaning | 11 | OPEN | — |
| B-46 | Conversation history injectable | 11 | OPEN | — |
| B-47 | Degraded mode bypasses controls/audit | 11 | OPEN | — |
| B-48 | Embedding fallback corrupts retrieval | 11 | OPEN | — |
| B-49 | No offline / network-failure handling | 8 | OPEN | — |
| B-50 | Notifications to wrong identifier | 5 | OPEN | — |
| F-FE-6 | Refresh interceptor no mutex, hard navigation | 3, 8 | OPEN | — |
| F-BE-3 | Prescription TypeError after persist → duplicates | 5 | OPEN | — |
| F-AUTH-4 | Refresh token accepted as access token | 3 | OPEN | — |
| F-AUTH-5 | `/auth/verify` ignores blocklist | 3 | OPEN | checks isActive, not revocation list |
| AI-6 | Groundedness check only when chunks retrieved; 28 % overlap threshold | 11 | OPEN | — |
| AI-7 | admin-analytics bypasses portal policy, no rate limit/audit | 11 | OPEN | — |
| AI-8 | Internal-only gate compares undefined env; Host-header fallback | 11 | OPEN | — |
| AI-9 | Disclaimer as separate field, null on emergency paths | 11 | OPEN | — |
| AI-10 | No cost cap; telemetry cost never recorded | 11 | OPEN | — |
| AI-11 | No overall AI request deadline (~4.5 min worst case) | 11 | OPEN | — |
| AI-12 | Sync full-corpus scan + readFileSync on event loop | 11 | OPEN | — |
| AI-13 | Alternate retrieval paths unverified for audience/patient filters | 11 | OPEN | — |
| API-1 | No API versioning / OpenAPI | 5 | OPEN | — |
| API-2 | Leaky error envelope, no requestId | 5 | OPEN | — |
| API-3 | No outbound timeouts | 5 | OPEN | — |
| API-4 | Global 10 MB body limit | 12 | OPEN | — |
| API-5 | Unbounded / unreachable pagination | 5 | OPEN | — |
| API-6 | Full-record responses without select | 5 | OPEN | — |
| DB-1 | Dates as strings, no time zone | 2 | OPEN | — |
| DB-2 | No VarChar / CHECK constraints | 2 | OPEN | — |
| DB-3 | Unbounded growth (otp, login, notifications) | 7 | OPEN | — |
| DB-4 | Sequelize seed script; default admin PIN 123456; role vs userType | 0, 2 | IN_PROGRESS | Sequelize/hardcoded seed scripts deleted; seed.js has no default PIN; role vs userType in Phase 2/3 |
| DB-5 | Patient identity: nullable unique ID, empty-string phone | 2 | OPEN | — |
| DB-6 | Mutable clinical records without history | 2, 9 | OPEN | — |
| DB-7 | No GST invoice serial | 2 | OPEN | — |
| DB-8 | Legacy PascalCase tables | 2 | OPEN | — |
| RT-1 | No optimistic concurrency (lost updates) | 2, 5 | OPEN | — |
| RT-2 | WebRTC initiator race, duplicated handlers, no TURN | 7 | OPEN | — |
| OPS-1 | No health/readiness | 7 | OPEN | — |
| OPS-2 | Bad graceful shutdown | 7 | OPEN | — |
| OPS-3 | Root containers, unpinned images, no limits | 7 | OPEN | — |
| OPS-4 | No log shipping/retention; PHI IDs and OTPs in logs | 12 | OPEN | — |
| OPS-5 | No downtime/paper-fallback procedure | 12 | OPEN | — |
| OPS-6 | CERT-In: NTP, 180-day logs, PoC | 12 (+ human) | OPEN | — |
| FE-P1 | TanStack Query unused, no code splitting, images unoptimised, debounce unused | 8 | OPEN | — |
| FE-P2 | MetaMask suppressor swallows errors; no error boundary | 8 | OPEN | — |
| FE-A11Y | WCAG 2.1 AA failures (§5.3) | 8 | OPEN | — |
| DOC-1 | Status docs wrong in both directions; DISHA/HIPAA claims | 0, 14 | IN_PROGRESS | superseded docs archived (docs/archive/2026-10), docs:check guards claims; full doc set Phase 14 |
| CL-1 | No terminology coding (SNOMED/LOINC/ICD) | 9 | OPEN | — |
| CL-2 | No break-glass | 4 | OPEN | — |
| CL-3 | Duplicate patient detection absent | 5 | OPEN | — |
| ABDM-1 | ABDM/FHIR/HFR/HPR not started | DEFERRED (§3.8) | DEFERRED (§3.8) | — |
| D-1 … D-10 | Status-doc defects (allowlists, decommissioned model, AI audit, admin analytics 403, corpus HTML, cache telemetry, provenance tag, Fabric queue, cold start, OTP log) | 11 (D-1…D-7), 6 (D-8), 1 (D-9), 0 (D-10) | IN_PROGRESS | D-10 FIXED (= B-11); D-9 FIXED (compose healthchecks + service_healthy, API no longer waits on Fabric; dev stack healthy); D-1/D-2/D-4 PARTIAL; rest OPEN |
| N-xx | New findings from Phase 0.1 inspection of unaudited files | as assigned | — | see N-01…N-11 below |
| N-01 | Anonymous profile registration with body userId | 0 | FIXED | phase0.containment.test.js › N-01 (3 cases) |
| N-02 | Anonymous document upload endpoint to public IPFS | 0 | IN_PROGRESS | uploads disabled + rate-limited; Phase 6 file store |
| N-03 | Second Express backend + devAuthStore (MediVault-main/server.js) | 0 | FIXED | deleted in Phase 0 |
| N-04 | Hospital application creates active hospital_admin with unverified contact | 0 | IN_PROGRESS | confined to own pending hospital; Phase 3 invite flow |
| N-05 | Fabric private keys tracked in git | 0 | IN_PROGRESS | untracked; purge-history.md (human) |
| N-06 | GET /hospital/:id public full row | 0 | FIXED | phase0.containment.test.js covers scope middleware |
| N-07 | admin /stats unauthenticated | 0 | FIXED | phase0.containment.test.js › B-02 stats case |
| N-08 | Duplicate compose with literal DB password | 0 | FIXED | file deleted |
| N-09 | LoadingSpinner not exported from components/common | 0 | FIXED | named export; next build has zero warnings (commit 31309da) |
| N-10 | Email/SMS recipients logged in full | 0 | FIXED | notification.service.js masking |
| N-11 | Temporary admin PIN stored in notifications table | 0 | FIXED | admin.routes.js emailBody only |
| N-12 | Hospital/admin portals render fabricated patients, invoices, claims, lab orders and report fake success on failed writes | 1 | FIXED | mocks removed; failures surface as errors (commit d8202b4); catch-then-success grep = 0 |
| N-13 | Chat and medicine-marketplace screens call undefined wallet-era functions (HealthcareChat, PatientMedicines) | 1 | OPEN | lint no-undef (suppressed); removed with Fabric in Phase 6 |
| N-14 | AdminDoctorsManagement rendered an undefined icon component (FiCalendar not imported) | 1 | FIXED | import added; react/jsx-no-undef clean |
