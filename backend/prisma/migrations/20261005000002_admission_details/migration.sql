-- Phase 5 · bed admissions (B-31): the admission history row carries the reason and
-- type given at admission (previously squeezed into a JSON string on the bed).
-- Ward size is bounded (brief §6 Phase 5.2: totalBeds ≤ 500).
--
-- rollback: ALTER TABLE "bed_admissions" DROP COLUMN "admissionReason", DROP COLUMN "admissionType";
--   ALTER TABLE "wards" DROP CONSTRAINT "wards_total_beds_chk";

CREATE TYPE "AdmissionType" AS ENUM ('elective', 'emergency', 'day_care', 'transfer');

ALTER TABLE "bed_admissions"
  ADD COLUMN "admissionReason" VARCHAR(2000),
  ADD COLUMN "admissionType" "AdmissionType" NOT NULL DEFAULT 'elective';

ALTER TABLE "wards" ADD CONSTRAINT "wards_total_beds_chk" CHECK ("totalBeds" BETWEEN 0 AND 500) NOT VALID;
