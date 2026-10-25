# Runbook — deploy and roll back

**Scope:** the compose deployment (`compose.yml`): postgres 17 (+ pgBackRest), valkey, seaweedfs
(lab object store), clamav, api, worker, web, ai-vaidya. The `release.yml` workflow automates
steps 2–6 for **staging**; **production** is the same steps behind a GitHub Environment with
required reviewers (a human approves; brief §4).

## Before a release

- `npm run verify:full` green on the release commit (lint, typecheck, tests, knip, build, docs).
- CI green on the branch: `ci.yml`, `security.yml` (Trivy 0 critical), `e2e.yml`.
- Migrations reviewed: every new migration has a `-- rollback:` note; a destructive change needs
  the `-- destructive-approved:` marker and a backup taken right before (`sh scripts/dr/backup-now.sh full`).
- Images are built once, signed (cosign) and deployed **by digest** — never rebuilt per environment.

## Deploy

1. Record the currently running image digests (`docker compose images`) — they are the rollback target.
2. Take a backup if the release has migrations: `sh scripts/dr/backup-now.sh full`.
3. Pull the new images by digest; `docker compose pull`.
4. Migrate with the owner connection: `npm run prisma:migrate -w backend`
   (`prisma migrate deploy`; never `db push`, never `--accept-data-loss`, never `migrate reset`).
   Migrations must be backwards-compatible with the previous release (expand → deploy → contract),
   so the old API keeps working against the new schema during the switch.
5. Roll the services one at a time: `docker compose up -d --no-deps api` (then `worker`, `web`,
   `ai-vaidya`). Each API replica drains on SIGTERM: readiness fails first, in-flight requests
   complete (`SHUTDOWN_DRAIN_MS`, `SHUTDOWN_TIMEOUT_MS`; Gate 7).
6. Smoke test: `/health/ready` on every replica; sign in as a synthetic user; open a patient
   chart under consent; `npm run audit:verify -w backend` (the chain still verifies).
7. Watch the Engineering dashboard for 15 min: 5xx rate, p95, queue depth, audit-seal lag.

## Roll back

- **Application only (no migration in the release):** redeploy the recorded digests
  (`docker compose up -d --no-deps api worker web ai-vaidya` with the previous image references).
- **Release with migrations:** migrations are forward-only. Because they are expand-only, the
  previous application runs against the new schema — roll back the application as above and leave
  the schema. If a migration itself is wrong, write a new corrective migration; follow its
  `-- rollback:` note only on a copy first.
- **Data damaged:** stop writes (scale `api` and `worker` to 0), then point-in-time restore
  ([backup-restore.md](backup-restore.md)). Clinical, consent, financial and audit rows are never
  deleted by hand.
- After any rollback: incident note ([incident-response.md](incident-response.md)), and a FINDINGS row.
