-- Phase 6.1 (step 1 of 2): flags for documents stored on the public gateway before the
-- encrypted file store. `npm run legacy:export-ipfs -w backend` exports every pointer
-- (and, with a rotated key, re-links the files into clinical_documents); migration
-- 20261007000003_retire_ipfs then flags what was not re-linked and drops the pointers.
-- rollback: ALTER TABLE lab_reports DROP COLUMN "legacyDocumentUnavailable";
--   ALTER TABLE medical_records DROP COLUMN "legacyDocumentUnavailable", DROP COLUMN "migratedDocumentId".

ALTER TABLE "lab_reports" ADD COLUMN "legacyDocumentUnavailable" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "medical_records"
  ADD COLUMN "legacyDocumentUnavailable" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "migratedDocumentId" UUID;
ALTER TABLE "medical_records" ADD CONSTRAINT "medical_records_migratedDocumentId_fkey"
  FOREIGN KEY ("migratedDocumentId") REFERENCES "clinical_documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE UNIQUE INDEX "medical_records_migratedDocumentId_key" ON "medical_records"("migratedDocumentId");
