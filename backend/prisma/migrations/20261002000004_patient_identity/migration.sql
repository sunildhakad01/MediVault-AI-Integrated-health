-- Phase 2 · patient identity (Audit §7.6 DB-5).
-- - uniquePatientId: mandatory, DB-generated "MV-" + 9 Crockford base32 + Luhn-32
--   check character; pre-existing ad-hoc IDs are kept in legacyPatientId.
-- - phone/email: nullable, no empty-string placeholders (empty → NULL).
-- - ABHA number / address: separate nullable unique columns.
-- - trigram index on fullName for duplicate-patient detection (brief §6 5.13).
--
-- rollback: UPDATE patients SET "uniquePatientId" = "legacyPatientId" WHERE "legacyPatientId" IS NOT NULL;
--   ALTER COLUMN "uniquePatientId" DROP NOT NULL, DROP DEFAULT; DROP COLUMN "legacyPatientId",
--   "abhaNumber", "abhaAddress"; ALTER COLUMN "phone" SET DEFAULT '' (NULLs stay NULL);
--   DROP INDEX "patients_fullName_trgm_idx".

ALTER TABLE "patients" ADD COLUMN "legacyPatientId" TEXT;
ALTER TABLE "patients" ADD COLUMN "abhaNumber" VARCHAR(17);
ALTER TABLE "patients" ADD COLUMN "abhaAddress" VARCHAR(100);

UPDATE "patients" SET "legacyPatientId" = "uniquePatientId"
 WHERE "uniquePatientId" IS NOT NULL AND "uniquePatientId" !~ '^MV-[0-9A-HJKMNP-TV-Z]{10}$';
UPDATE "patients" SET "uniquePatientId" = mv_new_patient_id()
 WHERE "uniquePatientId" IS NULL OR "uniquePatientId" !~ '^MV-[0-9A-HJKMNP-TV-Z]{10}$';

ALTER TABLE "patients" ALTER COLUMN "uniquePatientId" SET DEFAULT mv_new_patient_id();
ALTER TABLE "patients" ALTER COLUMN "uniquePatientId" SET NOT NULL;
ALTER TABLE "patients" ADD CONSTRAINT "patients_uniquePatientId_format_chk"
  CHECK ("uniquePatientId" ~ '^MV-[0-9A-HJKMNP-TV-Z]{10}$' AND right("uniquePatientId", 1) = mv_luhn32_check(substr("uniquePatientId", 4, 9)));

ALTER TABLE "patients" ALTER COLUMN "phone" DROP NOT NULL;
ALTER TABLE "patients" ALTER COLUMN "phone" DROP DEFAULT;
UPDATE "patients" SET "phone" = NULL WHERE btrim("phone") = '';
UPDATE "patients" SET "email" = NULL WHERE btrim("email") = '';
UPDATE "patients" SET "alternatePhone" = NULL WHERE btrim("alternatePhone") = '';

-- ABHA linked through the users table moves to the patient (the identity it describes).
UPDATE "patients" p SET "abhaNumber" = u."abhaId"
  FROM "users" u WHERE u."userId" = p."userId" AND u."abhaId" ~ '^[0-9]{2}-?[0-9]{4}-?[0-9]{4}-?[0-9]{4}$';

CREATE UNIQUE INDEX "patients_legacyPatientId_key" ON "patients"("legacyPatientId");
CREATE UNIQUE INDEX "patients_abhaNumber_key" ON "patients"("abhaNumber");
CREATE UNIQUE INDEX "patients_abhaAddress_key" ON "patients"("abhaAddress");
CREATE INDEX "patients_fullName_idx" ON "patients" USING GIN ("fullName" gin_trgm_ops);
