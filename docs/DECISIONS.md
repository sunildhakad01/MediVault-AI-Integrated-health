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
