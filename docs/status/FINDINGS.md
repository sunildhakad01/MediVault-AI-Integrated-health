# Findings tracker

Source: brief §9 + Phase 0.1 baseline. `FIXED` only with evidence. Detail: [BASELINE.md](../audit/BASELINE.md).

| ID | Title | Phase | Status | Evidence |
|---|---|---|---|---|
| B-01 | Anonymous registration as admin | 0, 3 | FIXED | `phase0.containment.test.js` › B-01 (strict registration schema, old set-pin gone); every non-patient account is invite-only — `auth-sessions.test.ts` › invites are single-use and provision the invited role |
| B-02 | `x-admin-session` header backdoor | 0, 4 | FIXED | header gone (Phase 0); every route now runs the policy engine — `adversarial.test.ts` › anonymous → 401 on every non-public route (167 routes) |
| B-03 | 44 endpoints unauthenticated | 0, 4 | FIXED | every route declares a policy, boot fails otherwise; 24 public routes each with a justification (docs/generated/endpoints.md) — `adversarial.test.ts` › anonymous → 401 (167), wrong role → 403 (1068 checks) |
| B-04 | Payment forgery endpoint | 5 | FIXED | offline settlement only by billing staff/hospital admin with a reconcilable reference for the stored total; online pay verifies the signature; webhook HMAC + applied once — `api-correctness.test.ts` › billing and payments |
| B-05 | No tenant binding | 4 | FIXED | tenant resolved from the DB, API runs as mv_app with RLS in one transaction per request — `adversarial.test.ts` › tenant swap → 404 (61 routes); `auth-sessions.test.ts` replicas on mv_app |
| B-06 | Consent on 4 of ~30 PHI endpoints / record-id bypass | 4 | FIXED | record-level consent (category + purpose + window) for every clinical PHI action, resolved from the record — `adversarial.test.ts` › consent lifecycle; `authz-engine.test.ts` › consent and break-glass |
| B-07 | Role guards inert (role not in token) | 3 | FIXED | role read from the DB-backed session row on every request — `launch.security.test.js` › a live session authenticates; role comes from the session row |
| B-08 | Pinata credential in browser bundle | 0, 6 | IN_PROGRESS | utils/ipfs.js deleted, env stripped, bundle grep clean (phase0-gate.md); key rotation = human §4.1 |
| B-09 | Next.js auth secret default literal | 0, 3 | FIXED | devAuthStore + legacy server.js deleted; AI verifies via API (ai_vaidya/api/backend_auth.js) |
| B-10 | JWT_SECRET hardcoded fallback | 0, 3 | FIXED | `phase0.containment.test.js` › B-09/B-10 (4 cases incl. boot refusal) |
| B-11 | OTP console.log ×4 | 0 | FIXED | `phase0.containment.test.js` › B-11 OTP log test; SMS fallback no longer logs bodies |
| B-12 | No backup/restore/DR | 2, 13 | FIXED | pgBackRest WAL archiving + scheduled encrypted backups; restore-drill-2026-10-02.md (RTO 15 s, marker present, checksums identical) |
| B-13 | No migrations directory | 2 | FIXED | tests/integration/data-foundation.test.ts › "an empty database migrated from history matches schema.prisma"; CI bans prisma db push |
| B-14 | PHI to US LLM endpoints unredacted | 11 | OPEN | — |
| B-15 | Text-to-SQL reads PHI tables | 11 | OPEN | — |
| B-16 | AI caches before consent, not user-keyed | 11 | OPEN | — |
| B-17 | No TLS | 12 | OPEN | — |
| B-18 | Datastore ports published / default creds | 1, 12 | IN_PROGRESS | dev binds 127.0.0.1; prod overlay publishes no datastore ports; Valkey password mandatory (compose.yml); Fabric file retired; TLS in Phase 12 |
| B-19 | NODE_ENV=development in compose | 1, 7 | FIXED | base compose builds the production stage; `compose.prod.yml` sets `NODE_ENV=production`; `development` only in `compose.dev.yml`; gate7 ran the production images |
| B-20 | Drug safety: 15 pairs, brand-blind, override unrecorded | 9 (+ human §4.5) | OPEN | — |
| B-21 | No record-access audit log | 2, 4 | FIXED | access_audit row in the same transaction as each PHI read/write, denials too; hash chain sealed by the worker — `adversarial.test.ts` › access audit (incl. tamper detection); `npm run audit:verify` |
| B-22 | AI audit persists nothing | 11 | OPEN | — |
| B-23 | Money stored as Float | 2 | FIXED | migration 6 (integer paise + CHECKs); tests/integration/data-foundation.test.ts › money columns reject negatives; zoned-paise.test.ts |
| B-24 | Cascade deletes destroy clinical history | 2 | FIXED | migration 7 (ON DELETE RESTRICT); tests/integration/data-foundation.test.ts › deleting a doctor with history is refused |
| B-25 | PHI unencrypted on public IPFS | 6 | FIXED | encrypted PostgreSQL store: per-file AES-256-GCM data keys wrapped by the KEK, 1 MiB chunks bound to position, ClamAV, EXIF stripped (`file-store.test.ts` › upload → download; pg_dump has no plaintext canary); gateway pointers exported, re-linkable with a rotated token, then dropped (`legacy-retirement.test.ts`) |
| B-26 | No idle/session timeout | 3, 8 | FIXED | server: `launch.security.test.js` › staff locked at 5 min, idle expiry at 15 min (fake timers); patients 30 min; UI lock overlay + re-auth modal `e2e/auth.spec.mjs` › expired session is renewed in place |
| B-27 | Logout doesn't revoke; fail-open revocation | 3 | FIXED | `auth-sessions.test.ts` › logout on replica A → the very next request on replica B fails; Valkey stalled → Postgres fallback, never fail-open; stale cache after a stall never served |
| B-28 | One transaction in backend | 5 | FIXED | every policed request runs in one transaction that rolls back on any error, side effects go to the outbox inside it (`api-correctness.test.ts` › a failed builder route keeps nothing it wrote; › staff and the transactional outbox) |
| B-29 | No idempotency keys | 5 | FIXED | Idempotency-Key on appointments, prescriptions, lab orders, invoices, payments, consent grants, beds, staff (replay, 422 on reuse, one row under concurrency); payment verify/webhook are idempotent by gateway id (`api-correctness.test.ts` › idempotency keys; › V6 double payment / double prescription; › webhook). Encounters arrive in Phase 7, uploads in Phase 6 |
| B-30 | Appointment double-booking | 2, 5 | FIXED | booking only on a free grid slot (schedule, leave, not past); partial unique index → 409 SLOT_TAKEN; 8 concurrent bookings → one; free slots exclude bookings — `api-correctness.test.ts` › appointments, doctors, patients |
| B-31 | Bed admit/discharge race | 2, 5 | FIXED | admit/discharge lock the bed and write bed_admissions; 10 concurrent admits → one — `api-correctness.test.ts` › beds: contention and admission history |
| B-32 | Pharmacy stock absolute write | 5 | FIXED | quantity changes only through append-only ledger movements applied atomically (never below zero); controlled dispensing records patient, prescriber, dispenser and a different-staff witness — `api-correctness.test.ts` › pharmacy stock ledger |
| B-33 | Five indexes | 2 | FIXED | migration 9; reports/raw/phase2-explain.txt — 12 hot queries index-backed on 10k/100k load data |
| B-34 | Rate limiting on 2/21 modules, in-process | 5 | FIXED | Valkey-backed: per-IP ceiling + per-session default ahead of the routers, stricter tiers on search/upload/export/ABHA/applications; the auth flow keeps its own per-IP/per-identifier throttles (`api-correctness.test.ts` › rate limiting; `auth-sessions.test.ts` › repeated failures lock the account) |
| B-35 | 3.1 % schema validation | 5 | FIXED | 0 of 188 handlers without strict input schemas — builder routes plus `policy({ input })` on the auth flow, invites, break-glass and access log (`adversarial.test.ts` › validation count; › policy({ input }) on routes outside the builder) |
| B-36 | Cannot run 2 replicas (5 blockers) | 7 | FIXED | schedules on BullMQ run once across workers (`worker-jobs.test.ts`; gate7 › reminder delivered once, 2 workers); sockets + room state on Valkey (`runtime.test.ts` › teleconsult across replicas; gate7); rate limits in Valkey (`runtime.test.ts`, gate7 › global rate limit); sessions in PostgreSQL + cache (`auth-sessions.test.ts` › revoked on replica B); no in-process state left in the API |
| B-37 | No observability | 12 | OPEN | — |
| B-38 | No CI/CD, no staging | 1, 12 | IN_PROGRESS | .github/workflows/ci.yml (lint, typecheck, knip, tests, build, docs:check, gitleaks); verify:full passes locally; staging/CD in Phase 12 |
| B-39 | Consent re-grant erases revocation history | 2, 4 | FIXED | routes write consent_grants/consent_events only — `adversarial.test.ts` › consent lifecycle (revoked row kept, GRANTED/REVOKED/GRANTED events) |
| B-40 | Success toast after failed save | 5, 8 | OPEN | — |
| B-41 | Six pages call non-existent routes | 5 | FIXED | route diff 0 unmatched, CI step `npm run routes:diff` exits 1 on any unmatched call; admin screens on `/api/v1/platform` (`api-correctness.test.ts` › platform administration); Fabric-era wallet pages retired |
| B-42 | No patient identity banner; one-click destructive actions | 8 | IN_PROGRESS | banner: `GET /patients/:id/banner` (consent-gated, `api-correctness.test.ts` › patient identity banner), `PatientChartLayout` on every `/doctor/**/patients/[…]` route (`tests/banner-routes.test.ts`), browser `e2e/clinical-shell.spec.mjs`; Rx/issue buttons name the patient. Destructive-action confirmations pending (8.9) |
| B-43 | No autosave / unsaved-change guard | 8 | FIXED | `lib/offline/useAutosave.ts` (device copy 1 s, server draft 10 s, restore notice, server-based "Saved n s ago") + `useUnsavedGuard` (beforeunload + in-app dialog); `e2e/clinical-shell.spec.mjs` › consultation draft survives a forced reload and a dropped connection; `tests/offline.test.ts` |
| B-44 | Emergency detection is substring matching | 11 | OPEN | — |
| B-45 | Safety filter destroys meaning | 11 | OPEN | — |
| B-46 | Conversation history injectable | 11 | OPEN | — |
| B-47 | Degraded mode bypasses controls/audit | 11 | OPEN | — |
| B-48 | Embedding fallback corrupts retrieval | 11 | OPEN | — |
| B-49 | No offline / network-failure handling | 8 | FIXED | online banner (navigator.onLine + `/health/live` ping), encrypted IndexedDB write queue replayed in order, never "saved" before the server confirms, 409 → merge dialog (`ConsultationConflict`); unsynced writes block sign-out until confirmed; `tests/offline.test.ts`, `e2e/clinical-shell.spec.mjs` (Gate 8), `auth-sessions.test.ts` › draft key |
| B-50 | Notifications to wrong identifier | 5 | FIXED | every notification is an outbox row addressed by User.id, contacts resolved at delivery: notices, break-glass alerts, invites, reminders, overdue reviews (`api-correctness.test.ts` › outbox drain; › worker reminders; `adversarial.test.ts` › break-glass). The retired Fabric queue (removed in Phase 6) addresses admins by User.id too |
| F-FE-6 | Refresh interceptor no mutex, hard navigation | 3, 8 | FIXED | single-flight `utils/authEvents.js`; 401/423/step-up open in-page prompts — `e2e/auth.spec.mjs` › expired session is renewed in place without leaving the page |
| F-BE-3 | Prescription TypeError after persist → duplicates | 5 | FIXED | no `.length` on optional arrays; one prescription per appointment → 409 ALREADY_PRESCRIBED; idempotent replay returns the same prescription — `api-correctness.test.ts` › prescriptions |
| F-FE-2 | Tokens and identity kept in localStorage (`mv_*`) | 3 | FIXED | HttpOnly `__Host-mv_sid`; all 41 files moved to session state; one-time purge — `e2e/auth.spec.mjs` › nothing in web storage; legacy keys purged |
| F-AUTH-3 | Two role fields (`userType` + `role`), role read from a token claim | 3 | FIXED | single `Role` enum + memberships (migration `20261003000001_identity`); guards read the session actor |
| F-AUTH-4 | Refresh token accepted as access token | 3 | FIXED | no refresh or bearer tokens exist (opaque sessions only) — `launch.security.test.js` › a Bearer token is not an alternative; `/api/auth/*` removed. Service-to-service tokens (typ + aud, EdDSA, 60 s) arrive with the AI service split (Phase 11) |
| F-AUTH-5 | `/auth/verify` ignores blocklist | 3 | FIXED | `/auth/verify` deleted; `/api/v1/auth/me` reads the session row (revocation, stage, lock, account status) — `launch.security.test.js` › deactivated account refused; database failure fails closed |
| AI-6 | Groundedness check only when chunks retrieved; 28 % overlap threshold | 11 | OPEN | — |
| AI-7 | admin-analytics bypasses portal policy, no rate limit/audit | 11 | OPEN | — |
| AI-8 | Internal-only gate compares undefined env; Host-header fallback | 11 | OPEN | — |
| AI-9 | Disclaimer as separate field, null on emergency paths | 11 | OPEN | — |
| AI-10 | No cost cap; telemetry cost never recorded | 11 | OPEN | — |
| AI-11 | No overall AI request deadline (~4.5 min worst case) | 11 | OPEN | — |
| AI-12 | Sync full-corpus scan + readFileSync on event loop | 11 | OPEN | — |
| AI-13 | Alternate retrieval paths unverified for audience/patient filters | 11 | OPEN | — |
| API-1 | No API versioning / OpenAPI | 5 | FIXED | every route under `/api/v1`, OpenAPI 3.1 generated to `packages/contracts/openapi.json` and checked by docs:check (`api-correctness.test.ts` › OpenAPI 3.1) |
| API-2 | Leaky error envelope, no requestId | 5 | FIXED | one envelope with UUIDv7 request ids, no stacks (`api-correctness.test.ts` › error envelope and request ids) |
| API-3 | No outbound timeouts | 5 | FIXED | Razorpay, ABDM, e-mail and SMS through `callProvider` (timeout + circuit breaker); legacy mailer bounded too (`tests/platform/outbound.test.ts`; `api-correctness.test.ts` › code and notice delivery) |
| API-4 | Global 10 MB body limit | 12 | OPEN | — |
| API-5 | Unbounded / unreachable pagination | 5 | FIXED | cursor pagination (limit ≤ 100) on every list; reference catalogues and candidate lists bounded (`api-correctness.test.ts` › cursor pagination) |
| API-6 | Full-record responses without select | 5 | FIXED | builder routes select columns and pass an output schema that strips undeclared fields (`api-correctness.test.ts` › public directory shows approved doctors only, without contact details) |
| DB-1 | Dates as strings, no time zone | 2 | FIXED | migration 5 (timestamptz, date, minutes); booking uses hospital time zone (zoned.ts tests) |
| DB-2 | No VarChar / CHECK constraints | 2 | FIXED | migration 8 (enums, CHECKs, VARCHAR limits) |
| DB-3 | Unbounded growth (otp, login, notifications) | 7, 12 | IN_PROGRESS | `retention.prune` (daily) removes expired OTP logs, ended sessions, delivered outbox events, read notifications, idempotency keys (`worker-jobs.test.ts` › retention pruning); `login_history` is kept on purpose (security log, CERT-In ≥ 180 d) — its archival goes with log retention in Phase 12 |
| DB-4 | Sequelize seed script; default admin PIN 123456; role vs userType | 0, 2 | IN_PROGRESS | Sequelize seed removed; seed.js/seed:dev without default PINs; User.role duplicate dropped with Phase 3 role model (DECISIONS) |
| DB-5 | Patient identity: nullable unique ID, empty-string phone | 2 | FIXED | migration 4; tests/integration/data-foundation.test.ts › patient MRN is generated, well-formed and check-digit verified |
| DB-6 | Mutable clinical records without history | 2, 9 | IN_PROGRESS | clinical_records + immutable clinical_record_versions (tests/integration/data-foundation.test.ts); encounters use them in Phase 9 |
| DB-7 | No GST invoice serial | 2 | FIXED | migration 6 mv_next_invoice_number; tests/integration/data-foundation.test.ts › invoice serial per hospital per FY |
| DB-8 | Legacy PascalCase tables | 2 | FIXED | migration 1 dropped legacy PascalCase tables after pg_dump |
| RT-1 | No optimistic concurrency (lost updates) | 2, 5 | IN_PROGRESS | version columns on mutable tables (migration 7); enforcement (409 CONFLICT_STALE_VERSION) in Phase 5 |
| RT-2 | WebRTC initiator race, duplicated handlers, no TURN | 7, 13 | IN_PROGRESS | initiator decided by the server and sent in the join ack (`runtime.test.ts` › teleconsult across replicas); short-lived TURN credentials + coturn (`runtime.test.ts` › TURN credentials); client removes every handler before re-adding, reconnect + audio-only fallback (code); a two-browser media E2E remains for Phase 13 |
| OPS-1 | No health/readiness | 7 | FIXED | `/health/live`, `/health/ready` (DB, migrations, shutdown; Valkey/ClamAV reported) — `runtime.test.ts` › health; gate7 › readiness 503 while draining |
| OPS-2 | Bad graceful shutdown | 7 | FIXED | SIGTERM: unready → drain → in-flight requests finish → sockets, Valkey, Prisma closed; worker finishes its job — gate7 › SIGTERM during a request completes it (upload 201, exit 0) |
| OPS-3 | Root containers, unpinned images, no limits | 7 | FIXED | production stages run as `node` with a healthcheck (`docker image inspect`, gate7 stack); every base and third-party image pinned `tag@sha256`; CPU/memory limits in `compose.prod.yml` (PostgreSQL and ClamAV with reservations); stop grace periods |
| OPS-4 | No log shipping/retention; PHI IDs and OTPs in logs | 12 | OPEN | — |
| OPS-5 | No downtime/paper-fallback procedure | 12 | OPEN | — |
| OPS-6 | CERT-In: NTP, 180-day logs, PoC | 12 (+ human) | OPEN | — |
| FE-P1 | TanStack Query unused, no code splitting, images unoptimised, debounce unused | 8 | IN_PROGRESS | TanStack provider + typed contract hooks + `useDebouncedValue` (`tests/query.test.tsx`); code splitting/budget pending |
| FE-P2 | MetaMask suppressor swallows errors; no error boundary | 8 | FIXED | suppressor already absent (grep); app + route `ErrorBoundary` reporting to Sentry (PHI-stripped, request id tag) — `tests/error-boundary.test.tsx` |
| FE-A11Y | WCAG 2.1 AA failures (§5.3) | 8 | OPEN | — |
| DOC-1 | Status docs wrong in both directions; DISHA/HIPAA claims | 0, 14 | IN_PROGRESS | superseded docs archived (docs/archive/2026-10), docs:check guards claims; full doc set Phase 14 |
| CL-1 | No terminology coding (SNOMED/LOINC/ICD) | 9 | OPEN | — |
| CL-2 | No break-glass | 4 | FIXED | /api/v1/break-glass (§3.4 rules), red banner, review queue, overdue alerts — `adversarial.test.ts` › break-glass end to end; `e2e/auth.spec.mjs` › break-glass |
| CL-3 | Duplicate patient detection absent | 5 | FIXED | phone + DOB or similar-name candidates; walk-in registration warns, never merges (`api-correctness.test.ts` › duplicate detection returns candidates; › walk-in: duplicates are offered) |
| ABDM-1 | ABDM/FHIR/HFR/HPR not started | DEFERRED (§3.8) | DEFERRED (§3.8) | — |
| D-1 … D-10 | Status-doc defects (allowlists, decommissioned model, AI audit, admin analytics 403, corpus HTML, cache telemetry, provenance tag, Fabric queue, cold start, OTP log) | 11 (D-1…D-7), 6 (D-8), 1 (D-9), 0 (D-10) | IN_PROGRESS | D-10 FIXED (= B-11); D-9 FIXED (compose healthchecks + service_healthy, API no longer waits on Fabric; dev stack healthy); D-8 FIXED (Fabric queue exported to `archive/legacy-data/` and dropped by `20261006000002_retire_fabric`, guarded by `legacy_exports`; `npm run removed-tech -- --only fabric` → 0); D-1/D-2/D-4 PARTIAL; rest OPEN |
| N-xx | New findings from Phase 0.1 inspection of unaudited files | as assigned | — | see N-01…N-11 below |
| N-01 | Anonymous profile registration with body userId | 0 | FIXED | phase0.containment.test.js › N-01 (3 cases) |
| N-02 | Anonymous document upload endpoint to public IPFS | 0 | FIXED | every upload route is authenticated and policed (adversarial › anonymous → 401), virus-scanned and encrypted (`file-store.test.ts`) |
| N-03 | Second Express backend + devAuthStore (MediVault-main/server.js) | 0 | FIXED | deleted in Phase 0 |
| N-04 | Hospital application creates active hospital_admin with unverified contact | 0, 3 | FIXED | application now creates an emailed invite (password + mandatory TOTP); the role is only effective after platform approval (D 2026-10-03) |
| N-05 | Fabric private keys tracked in git | 0 | IN_PROGRESS | untracked; purge-history.md (human) |
| N-06 | GET /hospital/:id public full row | 0 | FIXED | phase0.containment.test.js covers scope middleware |
| N-07 | admin /stats unauthenticated | 0 | FIXED | phase0.containment.test.js › B-02 stats case |
| N-08 | Duplicate compose with literal DB password | 0 | FIXED | file deleted |
| N-09 | LoadingSpinner not exported from components/common | 0 | FIXED | named export; next build has zero warnings (commit 31309da) |
| N-10 | Email/SMS recipients logged in full | 0 | FIXED | notification.service.js masking |
| N-11 | Temporary admin PIN stored in notifications table | 0 | FIXED | admin.routes.js emailBody only |
| N-12 | Hospital/admin portals render fabricated patients, invoices, claims, lab orders and report fake success on failed writes | 1 | FIXED | mocks removed; failures surface as errors (commit d8202b4); catch-then-success grep = 0 |
| N-13 | Chat and medicine-marketplace screens call undefined wallet-era functions (HealthcareChat, PatientMedicines) | 1 | FIXED | wallet-era pages and `useFabricAPI` deleted (`df55f0e`); `npm run routes:diff` → 0 |
| N-14 | AdminDoctorsManagement rendered an undefined icon component (FiCalendar not imported) | 1 | FIXED | import added; react/jsx-no-undef clean |
| N-15 | Legacy SUPERUSER role medivault_user (Sequelize era) still in the cluster | 2 | FIXED | migration 1 drops it after reassigning ownership |
| N-16 | Invoice creation wrote status 'pending' (not in enum) — every invoice creation failed | 2 | FIXED | invoices created as 'sent'; commit 970d9ca |
| N-17 | Claims/pharmacy routes checked role only — any hospital admin could read/modify any hospital's claims and stock | 2 | FIXED | requireHospitalScope on claimsPharmacy routes |
| N-18 | Consultation notes: doctor could attach a note to any appointment by sending patientId | 2 | FIXED | appointment ownership always enforced; patient/tenant taken from it |
| N-19 | AI-Vaidya consent check called a non-existent endpoint and defaulted to allowed=true on 404 / error | 3 | FIXED | `consent_cache.js` fails closed; data itself was always fetched through the API as the user (API consent still applied). Real consent check + 0 s caching: Phase 11 (N-21) |
| N-20 | AI-Vaidya internal audit/stats endpoints accepted requests when `AIVAIDYA_INTERNAL_SECRET` was unset (undefined === undefined) or Host was localhost | 3, 11 | IN_PROGRESS | unset secret no longer matches; Host-header trust removed when AI audit moves server-side (Phase 11) |
| N-21 | AI-Vaidya caches consent decisions for 5 minutes (brief §3.4: never cached) | 11 | OPEN | — |
| N-22 | Staff/doctor/admin accounts were created with emailed temporary PINs | 3 | FIXED | replaced by single-use invites (`createInvite`), step-up required; `auth-sessions.test.ts` › invites |
| N-23 | Consent middleware let platform admins bypass consent (`consent.middleware.js:24`) | 4 | FIXED | middleware deleted; platform roles get 403 on every clinical action — `authz-engine.test.ts` › platform admins never reach clinical PHI |
| N-24 | node-cron jobs (reminders, Fabric retry) ran inside the API process | 4 | FIXED | moved to the worker process (`src/worker/index.ts`), node-cron removed |
| N-25 | Public `GET /api/doctor/:id` returned the full doctor row (contact details, documents, signature image) | 4 | FIXED | public field selection; own profile via `/api/doctor/profile` |
| N-26 | Hospital "compliance" report and several screens claimed HIPAA/DISHA/DPDP compliance and controls that no longer existed | 4 | FIXED | report built from the hospital's own audit data with a "not a certification" note; claims removed from the UI |
| N-27 | Prescribing was open to every doctor account regardless of profession | 4 | FIXED | `professionType` (§3.7) with derived canPrescribe; `authz-engine.test.ts` › prescribing needs a prescribing profession |
| N-28 | Lab-report write accepted any client-chosen hospital; doctor registration accepted any hospitalId | 4 | FIXED | tenant from the order / actor membership; registration checks membership |
| N-29 | Prescribe-time interaction check uses a hand-written pair list (`utils/drugSafety.util.js`) beyond the §7.0.9 audit-named pairs; not from a licensed or cited source | 9 | OPEN | v1 prescriptions show "interaction screening is limited" and record any override with a reason; replaced by the Phase 9 InteractionProvider |
| N-30 | AI-Vaidya consent gate called the removed `/api/consent/check`, so every doctor question about a consented patient was refused (fail-closed) | 6 | FIXED | `ai_vaidya/core/consent_check.js` asks `GET /api/v1/consents/check/:patientId` as the user, uncached so a revocation applies at once (`ai_vaidya/tests/consent_check.test.js`, 7/7) |
| N-31 | AI-Vaidya context builder fetches `/patient/*` legacy paths (profile, history, prescriptions, labs, vitals), so answers carry no patient context; route diff does not scan `ai_vaidya/` | 11 | OPEN | — |
| N-32 | Doctor/hospital application "document upload" boxes stored nothing while the copy claimed encrypted, decentralised storage | 6, 8 | IN_PROGRESS | copy corrected (documents are collected offline by the verification team); a pre-approval upload flow is a Phase 8 feature |
| N-33 | `legacy_exports` was readable/writable by the API role (default privileges) despite being documented as owner-only | 6 | FIXED | `REVOKE ALL … FROM mv_app` in 20261007000001_clinical_files |
| N-34 | TOTP secrets and queued invite tokens were opened with the current KEK regardless of their stored key id, so a KEK rotation would break MFA sign-in | 6 | FIXED | `open()` takes the stored key id; `npm run keys:rotate` re-wraps file keys, TOTP secrets and invite tokens (`file-store.test.ts` › key rotation) |
| N-35 | Objects created after migration 13 were owned by the bootstrap superuser, and mv_owner (no BYPASSRLS, FORCE RLS) would have run data migrations blind — export guards counting 0 rows | 7 | FIXED | 20261008000003_migration_owner: mv_owner BYPASSRLS + CREATE on public, objects reassigned, event trigger assigns new objects to mv_owner (checked on a fresh database; `data-foundation.test.ts` updated) |
| N-36 | `audit.seal` had no lock: two sealers would fork the hash chain | 7 | FIXED | per-table advisory lock (`worker-jobs.test.ts` › two sealers racing keep one valid chain) |
| N-37 | The API role could INSERT/UPDATE `_prisma_migrations` | 7 | FIXED | 20261008000002_runtime_roles: SELECT only |
| N-38 | Prescription print windows (doctor Rx pad, patient prescriptions) wrote medicine names, instructions and patient details into a same-origin popup unescaped — stored XSS across doctor→patient sessions; the Rx pad also injected an inline `<script>` | 8 | FIXED | `utils/html.js` `escapeHtml` on every interpolation, opener calls `print()`; `MediVault-main/tests/html.test.ts` › neutralises markup; CSP now forbids inline script (`tests/csp.test.ts`) |
| N-39 | Doctor patient panel showed "Appointment reminder sent" without calling any server (B-40 pattern) | 8 | FIXED | panel removed; list rows open the consent-gated chart (`tests/banner-routes.test.ts`) |
| N-40 | "Prescribe" from appointments put patient name, age, sex and blood group in the URL (history, proxy logs) and the standalone `/doctor/prescribe` let any typed patient id be prescribed for with no identity banner | 8 | FIXED | `/doctor/prescribe` removed; prescribing only in the chart/consultation drawer pinned to the bannered patient; URLs carry opaque ids only (`tests/banner-routes.test.ts` › no demographics in the URL; `e2e/clinical-shell.spec.mjs`) |
| N-41 | `/doctor/consultation` and `/patient/lab-reports` wrapped themselves in Layout inside the app shell's Layout (duplicate sidebar, header and landmarks) | 8 | FIXED | pages render inside the shell only (seen in the Gate 8 browser run snapshot) |
