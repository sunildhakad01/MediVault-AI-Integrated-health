-- Phase 8.4 / brief §7.0.2: allergy status is a required patient-level tri-state shown in the
-- identity banner. Every existing patient starts NOT_YET_ASSESSED: the free-text allergies a
-- patient typed into their profile are self-reported and are never an assessment, and an
-- empty list is never "no known allergies". The clinician review that sets the status (with
-- coded entries for KNOWN_ALLERGIES) arrives with the clinical core in Phase 9.
-- rollback: ALTER TABLE patients DROP COLUMN "allergyStatus", DROP COLUMN "allergyStatusRecordedAt",
--           DROP COLUMN "allergyStatusRecordedBy"; DROP TYPE "AllergyStatus";
CREATE TYPE "AllergyStatus" AS ENUM ('NO_KNOWN_ALLERGIES', 'KNOWN_ALLERGIES', 'NOT_YET_ASSESSED');

ALTER TABLE "patients"
  ADD COLUMN "allergyStatus" "AllergyStatus" NOT NULL DEFAULT 'NOT_YET_ASSESSED',
  ADD COLUMN "allergyStatusRecordedAt" TIMESTAMPTZ(3),
  ADD COLUMN "allergyStatusRecordedBy" TEXT;

-- A recorded status names who recorded it and when; NOT_YET_ASSESSED carries neither.
ALTER TABLE "patients" ADD CONSTRAINT "patients_allergy_status_recorded_chk" CHECK (
  ("allergyStatus" = 'NOT_YET_ASSESSED' AND "allergyStatusRecordedAt" IS NULL AND "allergyStatusRecordedBy" IS NULL)
  OR ("allergyStatus" <> 'NOT_YET_ASSESSED' AND "allergyStatusRecordedAt" IS NOT NULL AND "allergyStatusRecordedBy" IS NOT NULL)
);
