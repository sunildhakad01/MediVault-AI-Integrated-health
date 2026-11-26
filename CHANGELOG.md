# Changelog

Release-level entries only ([Keep a Changelog](https://keepachangelog.com/)). Per-commit history is in git; state and evidence are in [docs/STATUS.md](docs/STATUS.md). MediVault is not certified.

## [Unreleased] — `release/trl4`

The TRL-4 programme ([brief](docs/agent/IMPLEMENTATION_BRIEF.md)): the audited prototype rebuilt phase by phase, on synthetic data in a lab environment.

### Added
- Single auth system: server sessions, CSRF, one-time codes on a new device (staff by e-mail), step-up, invitations.
- Central policy on every route, DB-resolved tenancy, row-level security, record-level consent, hash-chained access audit, break-glass with review.
- Encrypted file store in PostgreSQL (per-file keys, virus scan, metadata stripped).
- Worker on BullMQ, multiple API replicas, teleconsultation across replicas, health and graceful shutdown.
- Design system, typed query layer, identity banner, encrypted autosave and offline queue, CSP with per-request nonce, en / hi patient text (partial).
- Clinical core: field engine, calculators, encounters with sealed versions, five-gate prescription engine, generated PDFs, timeline, search.
- Workspaces: General, Nutrition, Physiotherapy, Psychology, Dermatology, Dentistry; doctor onboarding and workspace routing; independent practice registration.
- Vitals entry for nurses and doctors outside an encounter.
- AI-Vaidya behind the API: signed tokens, de-identification, per-user caches, text-to-SQL guard, safety filter, degraded mode, `ai_audit`, deadline and cost caps.
- Observability (logs, metrics, dashboards, alerts, traces, 180-day retention), Caddy edge with WAF, CI / CD workflows, runbooks, dead-letter review tool.
- Validation: adversarial access suite, E2E journeys, k6 contention and surge profiles, dependency-kill drills, restore drill, audit proof.
- TRL-4 evidence index generated from the reports (`docs/validation/TRL4_EVIDENCE.md`): 11 of 13 items met on 2026-11-24; the gaps are in STATUS.

### Changed
- Staff second step: the authenticator app (TOTP) and recovery codes are removed; a new device needs a code e-mailed to the account, step-up asks for the password (owner decision 2026-11-25, DECISIONS; weaker than TOTP).
- PostgreSQL 17, Valkey 8, Prisma 6, Express 5, Next.js 15, React 19, Node.js 24; money as integer paise.
- Every image stage after the base runs as an unprivileged user.

### Removed
- The retired document gateway, ledger chaincode, ORM and development auth store, and every Next.js API stub that shadowed the real API.

### Security
- Secrets removed from the working tree. **Credentials still need rotating and the history purging by a human** ([secrets-rotation](docs/runbooks/secrets-rotation.md)).
- The content-security policy now covers the toast library's styles; the committed E2E report blanks everything typed (passwords, PINs, codes); a Prisma CLI advisory (`effect`) is a dated exception.
