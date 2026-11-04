# AGENTS.md — MediVault

Multi-tenant hospital and clinic platform: patient, doctor, hospital and platform-admin portals, six specialty consultation workspaces, and the AI-Vaidya assistant. Lab-validated on synthetic data; not certified, not production-ready. State: [STATUS](docs/STATUS.md) · evidence: [TRL4_EVIDENCE](docs/validation/TRL4_EVIDENCE.md) · progress: [PROGRESS](docs/status/PROGRESS.md) · findings: [FINDINGS](docs/status/FINDINGS.md) · decisions: [DECISIONS](docs/DECISIONS.md). Programme: [brief](docs/agent/IMPLEMENTATION_BRIEF.md). How to work across sessions: [SESSION_PROTOCOL](docs/agent/SESSION_PROTOCOL.md).

## Repo map
- `backend/` — Express API (:3002), worker, Prisma schema and migrations, Vitest tests
- `MediVault-main/` — Next.js web app (:3000); talks only to the API
- `services/ai-vaidya/` — AI service (:8010, internal only); answers only API-signed requests
- `packages/clinical-core/` — forms, calculators, prescription gates, shared by web and API
- `packages/contracts/` — generated OpenAPI and types
- `e2e/` — Playwright journeys · `load/` — k6 profiles and the LLM stub
- `infra/` — Caddy edge, PostgreSQL + pgBackRest, observability config
- `scripts/` — docs generators, security checks, DR, gate drivers
- `docs/` — status, architecture, modules, clinical, runbooks, validation evidence
- `archive/` — read-only history (never built)

## Commands
```
cp .env.example .env                 # POSTGRES_PASSWORD, VALKEY_PASSWORD; backend/.env needs MV_KEK (32 random bytes, base64)
npm run ai:keys -w services/ai-vaidya -- --write   # API → AI token keys; provider keys: services/ai-vaidya/.env.example
npm run dev                          # compose dev stack: postgres, valkey, mailpit, api, worker, web
npm test                             # unit tests, all workspaces
npm run verify:quick                 # lint + typecheck + tests
npm run verify:full                  # + dead code, builds, docs check
npm run seed:dev                     # synthetic data; node backend/scripts/e2e-seed.js before E2E
npm run test:e2e                     # Playwright against the dev stack
npm run test:integration -w backend  # disposable PostgreSQL per suite (adversarial, safety)
npm run docs:gen                     # regenerate docs/generated, docs/modules, contracts
npm run db:migrate                   # schema changes (owner URL); the API runs as mv_app under RLS
npm run restore-drill                # V9
npm run routes:diff                  # web calls without a backend route
docker compose -p medivault-test -f compose.yml -f compose.test.yml -f compose.observability.yml up -d --build
                                     # test stack: 2 API replicas, 2 workers, edge; V6–V8 and gate drivers in backend/scripts, scripts/observability
```
Dev mail / SMS / OTPs: http://127.0.0.1:8025 · Postgres 127.0.0.1:5433 · test stack edge https://localhost:8443. Dev and test stacks share a network name: run one at a time.

## Invariants (must never break)
1. One auth system: server sessions in a Secure HttpOnly cookie; no token in web storage; no secret in `NEXT_PUBLIC_*`.
2. Every route declares a policy; the app refuses to boot otherwise.
3. Tenant and patient come from the database, never from input; RLS on every request.
4. Consent is checked per patient and category on every clinical read; revocation applies at the next request.
5. Audit is append-only and hash-chained; every PHI access and refusal is audited in the request's transaction.
6. Clinical, consent, financial and audit rows are never deleted or cascaded; they are voided, superseded or withdrawn.
7. No PHI, secrets, OTPs, PINs or prompts in logs.
8. Files stay in the encrypted store: no external object storage; uploads are scanned, refused if the scanner is down.
9. A signed record is immutable; an amendment is a new version with a reason.
10. Computed fields are read-only and computed on the server; no client total or score is trusted.
11. No fabricated codes, interactions, dosing limits, norms or instrument content; these come from reviewed or human-supplied sources.
12. Safety gates are hard: allergy stop, local-anaesthetic maximum, unsafe-diet guards, psychology risk escalation, laterality. Overrides only where designed, with a stored reason.
13. AI never writes clinical data; nothing identifiable reaches an external provider; every request has an `ai_audit` row.
14. Money is integer paise; contended writes are decided by the database; a request's side effects go through the outbox.
15. Success UI only after server confirmation; no `window.confirm` / `prompt`, no empty `catch`.

## Never
Mark a finding fixed or a gate passed without generated evidence. Weaken authz, consent, audit or safety to pass a test. Use `prisma db push`, `--accept-data-loss`, or `migrate reset` outside a throwaway database. Reintroduce IPFS, Pinata, Fabric, Sequelize, devAuthStore, node-cron in the API, or a second auth system. Run the git history purge, force-push, merge your own PR, or use `--no-verify`. Claim DISHA / HIPAA compliance or production readiness: never, the product is not certified.

## Where to look
| Task | Start here |
|---|---|
| A route's policy, resource, PHI | [endpoints](docs/generated/endpoints.md) → `docs/modules/<module>.md` |
| A table | [schema](docs/generated/schema.md) |
| Who may do what | [permissions](docs/generated/permissions.md), `backend/src/platform/authz/` |
| Sessions, MFA | [platform-auth](docs/modules/platform-auth.md) |
| Policies, consent, audit | [platform-authz](docs/modules/platform-authz.md) |
| RLS, migrations, roles | [platform-db](docs/modules/platform-db.md) |
| Worker, replicas, health | [platform-runtime](docs/modules/platform-runtime.md) |
| A form field, calculator, safety rule | `docs/clinical/<workspace>.md`, `packages/clinical-core/src/` |
| System shape | [ARCHITECTURE](docs/ARCHITECTURE.md) |
| An alert or outage | [on-call](docs/runbooks/on-call.md) |
| Environment variables | [env](docs/generated/env.md) |
| Module doc text | `scripts/docs/module-notes.mjs` (the rest is generated) |

## Code-review checklist
- [ ] New route: policy, strict input and output schemas, tenant from the database, audit on PHI, idempotency on money and booking.
- [ ] New table: `hospitalId` and RLS where hospital-scoped; no cascading delete of clinical, consent, financial or audit rows; migration checked for destructive statements.
- [ ] **P6 design test:** could a P6 (typed) field be P5 (selected), P2 (computed) or P1 (inherited)? If so, it is a defect.
- [ ] Clinical logic is in `clinical-core` with golden tests; nothing clinical invented.
- [ ] Every new screen: axe clean, keyboard reachable, identity banner on patient context, server-confirmed success.
- [ ] No PHI in logs, metrics labels or span attributes; route templates, not URLs.
- [ ] Tests fail without the change. PROGRESS, FINDINGS, STATUS and DECISIONS updated; `npm run docs:gen` run.
