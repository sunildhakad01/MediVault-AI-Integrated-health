# MediVault

A multi-tenant hospital and clinic platform: patient, doctor, hospital and platform-admin portals,
six specialty consultation workspaces, and the AI-Vaidya clinical assistant.

**Status:** validated in a laboratory on synthetic data, 12 of 13 TRL 4 items met (TRL 4 not claimed). Not
certified and not production-ready; no real patient data belongs in it. It is designed to support the
DPDP Act 2023, ABDM HDM Policy and CERT-In Directions, but has not been assessed against them. Current
state and what still needs a person: [docs/STATUS.md](docs/STATUS.md).

## Quick start (development)

Prerequisites: Node.js 24 (`.nvmrc`), Docker with Compose v2, Git.

```bash
npm install                                   # one install for every workspace
cp .env.example .env                          # set POSTGRES_PASSWORD and VALKEY_PASSWORD
cp backend/.env.example backend/.env          # set MV_KEK, DATABASE_URL, REDIS_URL
npm run ai:keys -w services/ai-vaidya -- --write
npm run dev                                   # the compose dev stack
npm run db:migrate
npm run seed:dev                              # synthetic data
```

| Service | URL |
|---|---|
| Web app | http://127.0.0.1:3000 |
| API | http://127.0.0.1:3002 (`/health/ready`) |
| Mailpit (dev e-mail, SMS and OTPs) | http://127.0.0.1:8025 |
| PostgreSQL 17 | 127.0.0.1:5433 |

Generate secrets with `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`.
The API refuses to start with a missing or weak secret. The AI-Vaidya embedding service is optional:
add `--profile ai` (and `-f compose.gpu.yml` for CUDA). After a Dockerfile change, recreate the stack
with `docker compose -f compose.yml -f compose.dev.yml up -d --build -V`.

## Common commands

| Command | Does |
|---|---|
| `npm run verify:quick` | lint + typecheck + unit tests, all workspaces |
| `npm run verify:full` | the above + dead-code check, builds, docs check |
| `npm run test:e2e` | Playwright journeys against the dev stack (seed first: `node backend/scripts/e2e-seed.js`) |
| `npm run test:integration -w backend` | disposable PostgreSQL per suite, including the adversarial access suite |
| `npm run docs:gen` | regenerate `docs/generated/*`, `docs/modules/*` and the API contract |
| `npm run routes:diff` | web-app API calls that have no backend route |
| `npm run terminology:import -- --system icd10 --version <release>` | load human-supplied code files from `data/terminology/` |
| `npm run restore-drill` | restore the latest backup into an empty database and verify it |

## Repository

| Path | Contents |
|---|---|
| `backend/` | Express 5 API, worker, Prisma schema and migrations |
| `MediVault-main/` | Next.js 15 web app |
| `services/ai-vaidya/` | AI service, reachable only through the API |
| `packages/` | `clinical-core` (forms, calculators, prescription gates), `contracts` (generated API types) |
| `e2e/`, `load/` | Playwright journeys; k6 load profiles |
| `infra/` | Caddy edge, database and observability configuration |
| `docs/` | Status, architecture, runbooks, validation evidence |

## Documentation

- [docs/STATUS.md](docs/STATUS.md) — current state, open items, what needs a human
- [docs/validation/TRL4_EVIDENCE.md](docs/validation/TRL4_EVIDENCE.md) — each validation item, with its generated report
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — how it fits together
- [AGENTS.md](AGENTS.md) — orientation for contributors and coding agents
- [docs/modules/](docs/modules/), [docs/clinical/](docs/clinical/) — per domain and per workspace
- [docs/generated/](docs/generated/) — endpoints, schema, permissions, environment, fields (generated)
- [docs/runbooks/](docs/runbooks/) — operational procedures; start with [on-call](docs/runbooks/on-call.md)
