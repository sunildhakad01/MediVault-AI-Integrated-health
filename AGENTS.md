# AGENTS.md — MediVault

Hospital/clinic platform (patient, doctor, hospital, admin portals + AI-Vaidya assistant).
Current work is governed by **[docs/agent/IMPLEMENTATION_BRIEF.md](docs/agent/IMPLEMENTATION_BRIEF.md)** (TRL-4 programme).
State: [docs/status/PROGRESS.md](docs/status/PROGRESS.md) · findings: [docs/status/FINDINGS.md](docs/status/FINDINGS.md) · decisions: [docs/DECISIONS.md](docs/DECISIONS.md).

## Repo map
- `backend/` — Express API (port 3002), Prisma schema + migrations, Vitest tests
- `MediVault-main/` — Next.js app (port 3000); talks only to the API
- `services/ai-vaidya/` — AI service (port 8010, internal only): answers only API-signed requests (`/api/v1/ai/*`)
- `archive/` — read-only history: retired ledger chaincode/config, legacy-data export manifests (never built)
- `scripts/` — `docs/route-diff.mjs`, `security/` (intrusion check, purge runbook)
- `docs/` — brief, status, audit baseline, runbooks, validation reports

## Run
```
cp .env.example .env              # POSTGRES_PASSWORD, VALKEY_PASSWORD; backend/.env needs MV_KEK (32 random bytes, base64)
npm run ai:keys -w services/ai-vaidya -- --write   # API → AI token keys; provider keys: services/ai-vaidya/.env.example
docker compose -f compose.yml -f compose.dev.yml up -d   # postgres 17, valkey 8, mailpit, api, web
#   + --profile ai for the embedding service (add -f compose.gpu.yml for CUDA)
npm run verify:quick              # lint + typecheck + tests (all workspaces)
npm run routes:diff               # frontend calls without a backend route
npm run prisma:migrate -w backend # schema changes (owner URL); the API itself runs as mv_app under RLS
docker compose -p medivault-test -f compose.yml -f compose.test.yml up -d --build postgres valkey clamav mailpit api worker
node backend/scripts/gate7.mts       # 2 API replicas + 2 workers (stop the dev stack first on 8 GB)
```
Dev mail/SMS/OTPs: http://127.0.0.1:8025 · API :3002 · web :3000 · Postgres 127.0.0.1:5433.

## Session protocol (brief §1)
Start: read this file + PROGRESS.md + only the current phase in brief §6. End: update PROGRESS
(tick, move ▶), FINDINGS rows closed (with test name), commit (Conventional Commits, `Closes: B-xx`).

## Never (brief §11, abridged)
- mark a finding fixed / gate passed without generated evidence; weaken authz, consent, audit, safety gates
- invent clinical codes, interactions, dosing limits or instrument content
- put tokens in web storage or secrets in `NEXT_PUBLIC_*`; log PHI, secrets, OTPs, PINs, prompts
- `prisma db push`, `--accept-data-loss`, `migrate reset` outside a throwaway DB; DELETE/cascade clinical, consent, financial or audit rows
- `window.confirm/prompt`, empty `catch`, success UI before server confirmation
- reintroduce IPFS, Pinata, Fabric, Sequelize, devAuthStore, node-cron in the API, or a second auth system
- never run the git history purge, force-push or merge your own PR; never claim DISHA/HIPAA compliance or production readiness (the product is not certified)
