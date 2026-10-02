# MediVault

A multi-tenant hospital and clinic platform: patient, doctor, hospital and platform-admin portals,
specialty consultation workspaces, and the AI-Vaidya clinical assistant.

**Status:** in active remediation toward TRL 4 (validated in a lab environment). Not certified and
not production-ready. It is designed to support the DPDP Act 2023, ABDM HDM Policy and CERT-In
Directions, but has not been assessed against them. See [docs/STATUS.md](docs/STATUS.md).

## Quick start (development)

Prerequisites: Node.js 24 (`.nvmrc`), Docker with Compose v2, Git.

```bash
npm install                                   # one install for every workspace
cp .env.example .env                          # set POSTGRES_PASSWORD and VALKEY_PASSWORD
cp backend/.env.example backend/.env          # set JWT_SECRET, DATABASE_URL, REDIS_URL
docker compose -f compose.yml -f compose.dev.yml up -d
```

| Service | URL |
|---|---|
| Web app | http://127.0.0.1:3000 |
| API | http://127.0.0.1:3002 (`/health`) |
| Mailpit (dev email, SMS and OTPs) | http://127.0.0.1:8025 |
| PostgreSQL 17 | 127.0.0.1:5433 |

Generate secrets with `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`.
The API refuses to start with a missing or weak secret.

The AI-Vaidya embedding service is optional: add `--profile ai` (and `-f compose.gpu.yml` for CUDA).

## Common commands

| Command | Does |
|---|---|
| `npm run verify:quick` | lint + typecheck + unit tests, all workspaces |
| `npm run verify:full` | the above + dead-code check, builds, docs check |
| `npm run docs:gen` | regenerate `docs/generated/*` |
| `npm run routes:diff` | web-app API calls that have no backend route |

## Repository

| Path | Contents |
|---|---|
| `backend/` | Express 5 API, Prisma schema and migrations |
| `MediVault-main/` | Next.js 15 web app and the AI-Vaidya service (moving to `services/`) |
| `infra/` | Container and database configuration |
| `docs/` | Status, architecture, runbooks, validation evidence |

## Documentation

- [docs/STATUS.md](docs/STATUS.md) — current state, open items, what needs a human
- [AGENTS.md](AGENTS.md) — orientation for contributors and coding agents
- [docs/generated/](docs/generated/) — endpoints, schema, permissions, environment (generated)
- [docs/runbooks/](docs/runbooks/) — operational procedures
