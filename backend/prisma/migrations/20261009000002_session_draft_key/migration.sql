-- Phase 8.6 / 8.7 (brief §6): drafts and queued writes kept in the browser (IndexedDB) are
-- encrypted with a per-session key. The key lives here, sealed by the KEK, and reaches the
-- browser only in memory (GET /api/v1/auth/draft-key, no-store): a reload of the same
-- session can decrypt its drafts, and once the session is revoked (logout, timeout, admin
-- revoke) the key is unobtainable and any ciphertext left on a shared device is useless.
-- Rotation keeps the row, so step-up and hospital switches keep the key.
-- rollback: ALTER TABLE auth_sessions DROP COLUMN "draftKeySealed", DROP COLUMN "draftKeyId";
ALTER TABLE "auth_sessions"
  ADD COLUMN "draftKeySealed" BYTEA,
  ADD COLUMN "draftKeyId" VARCHAR(64);
