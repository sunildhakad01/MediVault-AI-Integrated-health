-- Phase 5 · prescriptions: when a prescriber proceeds despite safety warnings, the
-- warnings shown, the stated reason, who and when are stored on the prescription
-- (previously a browser confirm() and nothing recorded).
--
-- rollback: ALTER TABLE "prescriptions" DROP COLUMN "safetyOverride";

ALTER TABLE "prescriptions" ADD COLUMN "safetyOverride" JSONB;
