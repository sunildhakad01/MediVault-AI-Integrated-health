-- Phase 11.11 (brief Build Spec XII): text a clinician inserted from an AI draft is recorded
-- with its own provenance class, P6_AI_ASSISTED, and the encounter remembers which free-text
-- fields were AI-assisted until it is signed (the signed version records them in its content).
-- rollback: ALTER TABLE "encounters" DROP COLUMN "aiAssistedFields"; (an enum value cannot be
--   dropped in place; it is unused once the column is gone).
ALTER TYPE "Provenance" ADD VALUE IF NOT EXISTS 'P6_AI_ASSISTED';
ALTER TABLE "encounters" ADD COLUMN "aiAssistedFields" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
