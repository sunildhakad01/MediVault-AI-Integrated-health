# Architecture

How the system is put together. State and evidence: [STATUS](STATUS.md). Why: [DECISIONS](DECISIONS.md). Per domain: [modules](modules/).

## Topology

```
Browser ── HTTPS ──► Caddy edge (TLS, Coraza WAF + OWASP CRS, rate limit, size limits, headers)
                       ├── /api/* /health/* /telemed/* ─► API (Express 5, N replicas)
                       └── everything else ───────────► Web (Next.js 15, pages router)

API ──► PostgreSQL 17 (RLS; role mv_app)        Worker (BullMQ, N replicas) ──► PostgreSQL, Valkey, SMTP / SMS
    ──► Valkey 8 (session cache, limits, queues, signalling)
    ──► ClamAV (upload scanning)                pgBackRest ──► S3-compatible repository (encrypted, WAL archive)
    ──► AI-Vaidya (internal only, signed tokens) ──► LLM providers (de-identified text only)
    ──► coturn (TURN credentials for teleconsultation)
```

| Service | Code / config | Notes |
|---|---|---|
| Edge | `infra/caddy/` | The only published service in production; the AI service is never routed |
| API | `backend/` | Stateless; port 3002 |
| Worker | `backend/src/worker/` | Scheduled jobs, PDF rendering, outbox delivery |
| Web | `MediVault-main/` | Talks only to the API; per-request CSP nonce (`middleware.ts`) |
| AI-Vaidya | `services/ai-vaidya/` | Answers only API-signed requests |
| Observability | `compose.observability.yml`, `infra/observability/` | Prometheus, Alertmanager, Grafana, Loki, Alloy, Tempo, exporters |

Compose files: `compose.yml` (base), `compose.dev.yml`, `compose.test.yml` (2 API replicas, 2 workers, edge, LLM stub), `compose.prod.yml`, `compose.release.yml`, `compose.observability.yml`, `compose.gpu.yml`.

## Request pipeline

Every route is declared through the policy registry; the app refuses to start if a route has none ([platform-authz](modules/platform-authz.md)).

1. **Edge:** TLS, WAF (bodies under `/api/` are validated by the API, see DECISIONS), rate limit per address, size limit per path.
2. **Rate limit:** per address, then per account; stricter tiers per route, shared across replicas through Valkey, in-process if Valkey is down.
3. **Authentication:** session cookie → actor (role, memberships, active hospital). CSRF token on writes. Step-up where declared ([platform-auth](modules/platform-auth.md)).
4. **Resource:** owning hospital and patient are loaded from the database, never taken from input. Not found → 404.
5. **Authorization:** role grant ([matrix](generated/permissions.md)) → tenant → ownership → consent for the PHI category, or an open break-glass session.
6. **Handler:** strict input schema, in **one RLS-scoped transaction**; side effects go to the outbox in the same transaction.
7. **Audit:** access audit row in that transaction (ALLOW), or written on refusal (DENY).
8. **Commit, then respond.** Output is checked against the response schema.

Idempotency-Key is honoured on money and booking writes. Contended resources are decided by the database (V6).

## Data model

Prisma schema and migrations in `backend/prisma/`; generated reference: [schema](generated/schema.md). Roles: `mv_owner` (migrations), `mv_app` (API, under RLS), `mv_audit_sealer` (sealing), `mv_ai_ro` (aggregate AI tables, read-only), `mv_monitor` (statistics only).

- **Tenancy:** `hospitalId` on hospital-scoped tables; RLS on every request ([platform-db](modules/platform-db.md)).
- **Clinical record:** encounters with sealed signed versions and amendments; provenance on every field (P1–P6); form definitions are versioned code in `packages/clinical-core/`, so old records keep their form.
- **Append-only:** consent events, audit tables, file chunks, published plan versions (triggers refuse changes). Clinical, consent, financial and audit rows are never deleted.
- **Money:** integer paise.

## Storage and encryption

- Files live in PostgreSQL: chunked, AES-256-GCM with a per-file key wrapped by the KEK; type sniffing, virus scan and metadata stripping on upload (`backend/src/platform/files/store.ts`). No external object store.
- Small secrets (invite tokens, and the TOTP secrets kept from before 2026-11-25): `backend/src/platform/crypto/secretbox.ts`. Rotation: [key-rotation](runbooks/key-rotation.md).
- Backups: pgBackRest full + WAL, encrypted ([backup-restore](runbooks/backup-restore.md)).
- Browser: nothing auth-related in web storage; autosave drafts and the offline queue are encrypted in IndexedDB.

## Background jobs

BullMQ on Valkey ([platform-runtime](modules/platform-runtime.md)); one schedule across replicas. `audit.seal`, `outbox.drain`, `reminders.minute`, `reminders.digest`, `breakglass.overdue`, `retention.prune`, `audit.verify`. A job failing all attempts goes to the dead-letter queue ([runbook](runbooks/incident-response.md)).

## AI boundary

The API decides tier, patient scope and consent, builds context under RLS, and signs a 60-second Ed25519 token bound to the body. The service de-identifies before any provider, checks red flags first, judges output with a safety filter that never rewrites, and enforces a deadline and cost caps. AI never writes clinical data. See [ai](modules/ai.md).

## Security controls

| Control | Where | Evidence |
|---|---|---|
| Single auth system, server sessions, a one-time code on a new device (staff by e-mail; no authenticator app since 2026-11-25) | `platform/auth/` | V2, `e2e/auth.spec.mjs` |
| Central policy on every route | `platform/http/policy.ts`, `platform/authz/` | adversarial suite (V2) |
| Row-level security | `platform/db/`, migrations | `data-foundation.test.ts` |
| Record-level consent, break-glass with review | `platform/consent/`, `modules/breakglass/` | `e2e/patient-journey.spec.mjs` |
| Hash-chained audit | `platform/audit/chain.ts` | V10 |
| No PHI in logs | `platform/log/logger.ts` | `privacy-logs.test.js` (V12) |
| De-identification before providers | `services/ai-vaidya/` | `outbound_canary.test.ts` (V12) |
| CSP with per-request nonce | `MediVault-main/lib/csp.ts` | `csp.test.ts`, ZAP (V3) |
| Edge: TLS, WAF, limits, headers | `infra/caddy/Caddyfile` | Gate 12 |
| Supply chain: pinned digests, SBOM, signing | `.github/workflows/` | `release.yml` (not yet run on GitHub) |

Index of all evidence: [TRL4_EVIDENCE](validation/TRL4_EVIDENCE.md).
