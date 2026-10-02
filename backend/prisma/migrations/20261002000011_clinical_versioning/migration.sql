-- Phase 2 · clinical record versioning infrastructure (DB-6, brief §7.0.4).
-- A ClinicalRecord groups one encounter's documents; each signature produces an
-- immutable ClinicalRecordVersion. Corrections are new versions that point at the
-- version they amend, with a reason. Encounters (Phase 9) link via encounterId.
--
-- rollback: DROP TABLE "clinical_record_versions", "clinical_records"; DROP FUNCTION
--   mv_clinical_version_guard(); DROP TYPE "SignatureMethod".

CREATE TYPE "SignatureMethod" AS ENUM ('STEP_UP_REAUTH_V1');

CREATE TABLE "clinical_records" (
    "id" UUID NOT NULL DEFAULT mv_uuidv7(),
    "hospitalId" TEXT NOT NULL,
    "patientId" TEXT NOT NULL,
    "encounterId" UUID,
    "workspace" VARCHAR(20) NOT NULL,
    "kind" VARCHAR(40) NOT NULL,
    "currentVersionNo" INTEGER NOT NULL DEFAULT 0,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "clinical_records_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "clinical_records_currentVersionNo_chk" CHECK ("currentVersionNo" >= 0)
);
ALTER TABLE "clinical_records" ADD CONSTRAINT "clinical_records_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "clinical_records" ADD CONSTRAINT "clinical_records_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "clinical_records_patientId_idx" ON "clinical_records"("patientId");
CREATE INDEX "clinical_records_hospitalId_idx" ON "clinical_records"("hospitalId");
CREATE UNIQUE INDEX "clinical_records_encounterId_key" ON "clinical_records"("encounterId");

CREATE TABLE "clinical_record_versions" (
    "id" UUID NOT NULL DEFAULT mv_uuidv7(),
    "recordId" UUID NOT NULL,
    "hospitalId" TEXT NOT NULL,
    "versionNo" INTEGER NOT NULL,
    "contentHash" CHAR(64) NOT NULL,
    "formDefinitionVersion" VARCHAR(40),
    "signedBy" TEXT NOT NULL,
    "signedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "signatureMethod" "SignatureMethod" NOT NULL,
    "amendsVersionId" UUID,
    "amendmentReason" VARCHAR(2000),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "clinical_record_versions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "clinical_record_versions_versionNo_chk" CHECK ("versionNo" >= 1),
    CONSTRAINT "clinical_record_versions_amendment_chk"
      CHECK (("versionNo" = 1 AND "amendsVersionId" IS NULL)
          OR ("versionNo" > 1 AND "amendsVersionId" IS NOT NULL AND length(btrim("amendmentReason")) >= 10))
);
ALTER TABLE "clinical_record_versions" ADD CONSTRAINT "clinical_record_versions_recordId_fkey" FOREIGN KEY ("recordId") REFERENCES "clinical_records"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "clinical_record_versions" ADD CONSTRAINT "clinical_record_versions_amendsVersionId_fkey" FOREIGN KEY ("amendsVersionId") REFERENCES "clinical_record_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "clinical_record_versions" ADD CONSTRAINT "clinical_record_versions_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE UNIQUE INDEX "clinical_record_versions_recordId_versionNo_key" ON "clinical_record_versions"("recordId", "versionNo");
CREATE INDEX "clinical_record_versions_amendsVersionId_idx" ON "clinical_record_versions"("amendsVersionId");
CREATE INDEX "clinical_record_versions_hospitalId_idx" ON "clinical_record_versions"("hospitalId");

-- Signed versions are immutable.
CREATE OR REPLACE FUNCTION mv_clinical_version_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'clinical_record_versions are immutable once signed (% rejected)', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END $$;
CREATE TRIGGER "clinical_record_versions_immutable" BEFORE UPDATE OR DELETE ON "clinical_record_versions"
  FOR EACH ROW EXECUTE FUNCTION mv_clinical_version_guard();
CREATE TRIGGER "clinical_record_versions_no_truncate" BEFORE TRUNCATE ON "clinical_record_versions"
  FOR EACH STATEMENT EXECUTE FUNCTION mv_clinical_version_guard();
