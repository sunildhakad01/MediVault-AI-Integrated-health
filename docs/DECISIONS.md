# Decisions

One line each: `date · decision · why · link`. Longer reasoning goes in `docs/adr/`.

- 2026-10-02 · `release/trl4` branches from `fix/full-remediation-v2@16aa0c5` (checkpoint of uncommitted session-5 work), not from `main@a904ad9` · `main` is the initial commit and lacks months of work; branching from it would discard it · [BASELINE](audit/BASELINE.md)
- 2026-10-02 · Phase 0 tenant binding is a DB-resolved membership middleware (`requireHospitalScope`), non-members get 404 · brief §2.14 (safer, simple, reversible) until the Phase 4 policy engine · `backend/src/middlewares/hospitalScope.middleware.js`
- 2026-10-02 · Pending (unapproved) hospitals' admins can only read their hospital and resubmit · confines the anonymous-application account (N-04) until Phase 3 invites · same file
- 2026-10-02 · Hospital application documents are optional while uploads are paused; verification team collects them · uploads to public IPFS stopped (B-25) and blocking onboarding is worse than offline document collection · `pages/hospital/register.js`
- 2026-10-02 · Existing IPFS documents stay readable through a credential-free gateway helper until Phase 6 migration · removing read access would hide clinical documents from patients · `MediVault-main/utils/legacyGateway.js`
- 2026-10-02 · AI-Vaidya authenticates by calling the API's `/auth/verify` (fail closed) instead of devAuthStore · single auth system (§3.3) before AI moves out in Phase 11 · `ai_vaidya/api/backend_auth.js`
- 2026-10-02 · Dev SMS without a provider is delivered to Mailpit as `<digits>@sms.mailpit.test`; production without a provider logs an error, never the body · OTPs must never reach logs (B-11) · `backend/src/services/notification.service.js`
- 2026-10-02 · Phase 0 tests stay on Jest; Vitest migration happens in Phase 1 with the rest of the toolchain · avoid two test runners mid-containment
- 2026-10-02 · Local dev Postgres password rotated by the agent (value only in untracked `.env`, `backend/.env`); other credentials are human-rotated · dev DB is local-only and the old value was public · [secrets-rotation](runbooks/secrets-rotation.md)
- 2026-10-02 · ESLint stays on 9.x (not 10) · eslint-plugin-react and jsx-a11y do not support 10 yet · `eslint.config.mjs`
- 2026-10-02 · Legacy lint violations are recorded in `eslint-suppressions.json` (ESLint bulk suppressions) instead of downgrading rules; every rule is an error, new violations fail, `npm run lint:prune` after fixes · keeps CI strict without rewriting 98 legacy files in Phase 1
- 2026-10-02 · New backend code is ESM TypeScript executed directly by Node 24 type stripping (`platform/` and `tests/` are `"type": "module"`, `erasableSyntaxOnly`); legacy CommonJS reaches it via `require(esm)` · no build step, incremental TS conversion through Phase 5
- 2026-10-02 · Backend tests mock CommonJS modules through Node's require cache (`tests/helpers/cjsMock.cjs`) · `vi.mock` cannot intercept `require()` inside CJS source; disappears with the Phase 5 ESM conversion
- 2026-10-02 · CI runs knip without export/type analysis (`npm run knip`); `npm run knip:exports` shows them · knip cannot follow `controller.method` property access on CommonJS requires (false positives); re-enabled when backend (Phase 5) and AI-Vaidya (Phase 11) are ESM. Unused files, dependencies, unlisted and duplicate checks are enforced at zero
- 2026-10-02 · `compose.observability.yml` and `compose.test.yml` are created with their content in Phases 12 and 7 · no empty placeholder files (brief §2.4)
- 2026-10-02 · Superseded docs archived in Phase 1 (not 14) to `docs/archive/2026-10/` with a SUPERSEDED header; minimal README.md and docs/STATUS.md created · `docs:check` must pass in CI from Phase 1
- 2026-10-02 · The permission matrix (§8.1) is transcribed to `backend/src/platform/authz/permissions.ts` in Phase 1 · `docs/generated/permissions.md` is generated from it; the Phase 4 engine consumes the same file
- 2026-10-02 · Web build-time ESLint disabled (`next.config.js`) · the repo-root lint with the suppression ratchet is authoritative; the build would otherwise re-lint without suppressions
- 2026-10-02 · Lab backup repository is SeaweedFS S3 (Apache-2.0), not MinIO · MinIO no longer distributes container images (Docker Hub and quay pulls fail); production uses an India-region S3 bucket either way · `compose.yml`, `infra/s3/`
- 2026-10-02 · Backup scheduler is a separate single-instance container sharing the data volume (read-only) and the Unix socket; WAL archive-push runs in the postgres container · brief §6 2.6 "pgBackRest container's own cron, one instance" · `infra/pgbackrest/`
- 2026-10-02 · API runtime stays on the bootstrap superuser until Phase 4 · RLS is FORCEd and legacy routes do not yet open `$withContext` transactions; switching `DATABASE_URL` to `mv_app` is a Phase 4 exit criterion (tracked in PROGRESS) · `docs/modules/platform-db.md`
- 2026-10-02 · `User.role` duplicate column is dropped with the Phase 3 role model, not in Phase 2 · it carries the only super-admin distinction today; dropping it first would break admin authorisation · brief §2.14
- 2026-10-02 · Added role `mv_audit_sealer` (not in the brief's list) · lets the seal job update only prevHash/rowHash/sealedAt while mv_app keeps INSERT+SELECT only on audit tables · migration 13
- 2026-10-02 · Times of day (doctor schedules, shifts) stored as minutes after midnight, not `time` · unambiguous, trivially validated, no driver time-zone surprises · migration 5
