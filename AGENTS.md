# AGENTS.md — MediVault

Hospital/clinic platform (patient, doctor, hospital, admin portals + AI-Vaidya assistant).
Current work is governed by **[docs/agent/IMPLEMENTATION_BRIEF.md](docs/agent/IMPLEMENTATION_BRIEF.md)** (TRL-4 programme).
State: [docs/status/PROGRESS.md](docs/status/PROGRESS.md) · findings: [docs/status/FINDINGS.md](docs/status/FINDINGS.md) · decisions: [docs/DECISIONS.md](docs/DECISIONS.md).

## Repo map
- `backend/` — Express API (port 3002), Prisma schema + migrations, jest tests
- `MediVault-main/` — Next.js app (port 3000) + `ai_vaidya/` (AI service, moves to `services/` in Phase 11)
- `fabric/` — retired Hyperledger Fabric network (removed in Phase 6; do not extend)
- `scripts/` — `docs/route-diff.mjs`, `security/` (intrusion check, purge runbook)
- `docs/` — brief, status, audit baseline, runbooks, validation reports

## Run
```
cp .env.example .env              # set POSTGRES_PASSWORD; backend/.env needs JWT_SECRET ≥ 32 chars
docker compose up -d postgres redis mailpit api-server
cd MediVault-main && npm run dev  # http://localhost:3000 ; dev mail/SMS/OTPs: http://127.0.0.1:8025
cd backend && npx jest            # tests
node scripts/docs/route-diff.mjs  # frontend calls without a backend route
```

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
- run the git history purge, force-push, merge your own PR; claim DISHA/HIPAA compliance or "production-ready"
