-- Phase 10e: Dentistry (brief §7.3).
-- 1. dental_odontogram_versions: the odontogram is the record. One version per encounter,
--    numbered per patient and hospital, pointing at the previous one; editable until its
--    encounter is signed, then immutable; never deleted. A new visit writes version N+1 and
--    never touches N.
-- 2. dental_perio_charts: one periodontal chart per encounter (six sites per tooth) with the
--    summary computed at save; frozen once signed.
-- 3. dental_procedures: procedures done in the visit (core + type detail, local anaesthetic
--    with the visit total checked against the §8.4 limits); voided with a reason, never
--    deleted; frozen once signed.
-- 4. prescriptions may use the DENTAL template; photographs can name a tooth; radiographs and
--    intra-oral photographs are image types.
-- rollback: DROP TABLE "dental_procedures", "dental_perio_charts", "dental_odontogram_versions";
--           DROP FUNCTION mv_dental_record_guard(); ALTER TABLE "clinical_images" DROP COLUMN "toothFdi";
--           restore prescriptions_template_chk (GENERAL, DERMATOLOGY); enum values stay (unused).

CREATE TABLE "dental_odontogram_versions" (
  "id" UUID NOT NULL DEFAULT mv_uuidv7(),
  "hospitalId" TEXT NOT NULL,
  "patientId" TEXT NOT NULL,
  "encounterId" UUID NOT NULL,
  "versionNo" INTEGER NOT NULL,
  "previousVersionId" UUID,
  "dentition" VARCHAR(10) NOT NULL,
  "content" JSONB NOT NULL,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  CONSTRAINT "dental_odontogram_versions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "dental_odontogram_versions_dentition_chk" CHECK ("dentition" IN ('PERMANENT', 'PRIMARY', 'MIXED')),
  CONSTRAINT "dental_odontogram_versions_versionNo_chk" CHECK ("versionNo" >= 1)
);
CREATE UNIQUE INDEX "dental_odontogram_versions_encounterId_key" ON "dental_odontogram_versions"("encounterId");
CREATE UNIQUE INDEX "dental_odontogram_versions_hospitalId_patientId_versionNo_key" ON "dental_odontogram_versions"("hospitalId", "patientId", "versionNo");
ALTER TABLE "dental_odontogram_versions" ADD CONSTRAINT "dental_odontogram_versions_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "dental_odontogram_versions" ADD CONSTRAINT "dental_odontogram_versions_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "dental_odontogram_versions" ADD CONSTRAINT "dental_odontogram_versions_encounterId_fkey" FOREIGN KEY ("encounterId") REFERENCES "encounters"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "dental_odontogram_versions" ADD CONSTRAINT "dental_odontogram_versions_previousVersionId_fkey" FOREIGN KEY ("previousVersionId") REFERENCES "dental_odontogram_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "dental_perio_charts" (
  "id" UUID NOT NULL DEFAULT mv_uuidv7(),
  "hospitalId" TEXT NOT NULL,
  "patientId" TEXT NOT NULL,
  "encounterId" UUID NOT NULL,
  "content" JSONB NOT NULL,
  "summary" JSONB NOT NULL,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  CONSTRAINT "dental_perio_charts_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "dental_perio_charts_encounterId_key" ON "dental_perio_charts"("encounterId");
CREATE INDEX "dental_perio_charts_patientId_idx" ON "dental_perio_charts"("patientId");
ALTER TABLE "dental_perio_charts" ADD CONSTRAINT "dental_perio_charts_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "dental_perio_charts" ADD CONSTRAINT "dental_perio_charts_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "dental_perio_charts" ADD CONSTRAINT "dental_perio_charts_encounterId_fkey" FOREIGN KEY ("encounterId") REFERENCES "encounters"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "dental_procedures" (
  "id" UUID NOT NULL DEFAULT mv_uuidv7(),
  "hospitalId" TEXT NOT NULL,
  "patientId" TEXT NOT NULL,
  "encounterId" UUID NOT NULL,
  "type" VARCHAR(30) NOT NULL,
  "teeth" SMALLINT[] NOT NULL DEFAULT ARRAY[]::SMALLINT[],
  "surfaces" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "detail" JSONB NOT NULL,
  "laAgent" VARCHAR(40),
  "laAdrenalineRatio" VARCHAR(20),
  "laCartridges" INTEGER,
  "laCartridgeVolumeMl" DECIMAL(4,2),
  "laTechnique" VARCHAR(20),
  "laTotalMg" DECIMAL(7,1),
  "rubberDam" BOOLEAN,
  "operator" VARCHAR(120) NOT NULL,
  "consentReference" VARCHAR(120) NOT NULL,
  "notes" VARCHAR(1000),
  "voidedAt" TIMESTAMPTZ(3),
  "voidedBy" TEXT,
  "voidReason" VARCHAR(300),
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  CONSTRAINT "dental_procedures_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "dental_procedures_consent_chk" CHECK (btrim("consentReference") <> ''),
  CONSTRAINT "dental_procedures_la_chk" CHECK (
    ("laAgent" IS NULL AND "laCartridges" IS NULL AND "laCartridgeVolumeMl" IS NULL AND "laTechnique" IS NULL AND "laTotalMg" IS NULL)
    OR ("laAgent" IS NOT NULL AND "laCartridges" BETWEEN 1 AND 20 AND "laCartridgeVolumeMl" > 0 AND "laTechnique" IS NOT NULL AND "laTotalMg" IS NOT NULL)),
  CONSTRAINT "dental_procedures_void_chk" CHECK (("voidedAt" IS NULL) = ("voidReason" IS NULL))
);
CREATE INDEX "dental_procedures_encounterId_idx" ON "dental_procedures"("encounterId");
CREATE INDEX "dental_procedures_patientId_idx" ON "dental_procedures"("patientId");
ALTER TABLE "dental_procedures" ADD CONSTRAINT "dental_procedures_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "dental_procedures" ADD CONSTRAINT "dental_procedures_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "dental_procedures" ADD CONSTRAINT "dental_procedures_encounterId_fkey" FOREIGN KEY ("encounterId") REFERENCES "encounters"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Dental records are never deleted, keep their identity, and freeze when their encounter is signed.
CREATE OR REPLACE FUNCTION mv_dental_record_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'dental records are never deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF EXISTS (SELECT 1 FROM encounters e WHERE e."id" = OLD."encounterId" AND e."status" = 'SIGNED') THEN
    RAISE EXCEPTION 'dental record % belongs to a signed encounter', OLD."id" USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW."encounterId" IS DISTINCT FROM OLD."encounterId" OR NEW."patientId" IS DISTINCT FROM OLD."patientId"
     OR NEW."hospitalId" IS DISTINCT FROM OLD."hospitalId" THEN
    RAISE EXCEPTION 'dental record % keeps its encounter', OLD."id" USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Nested: only odontogram versions have these columns (plpgsql does not short-circuit AND).
  IF TG_TABLE_NAME = 'dental_odontogram_versions' THEN
    IF NEW."versionNo" IS DISTINCT FROM OLD."versionNo" OR NEW."previousVersionId" IS DISTINCT FROM OLD."previousVersionId" THEN
      RAISE EXCEPTION 'odontogram version % keeps its place in the history', OLD."id" USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  RETURN NEW;
END $$;

DO $do$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['dental_odontogram_versions', 'dental_perio_charts', 'dental_procedures'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION mv_dental_record_guard()', t || '_guard', t);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY "tenant_isolation" ON %I
      USING (mv_bypass() OR "hospitalId" = mv_ctx('hospital_id')
             OR "patientId" = mv_ctx('patient_id') OR "patientId" = mv_ctx('authorized_patient_id'))
      WITH CHECK (mv_bypass() OR "hospitalId" = mv_ctx('hospital_id'))$p$, t);
    EXECUTE format('CREATE POLICY "definer_read" ON %I FOR SELECT TO mv_definer USING (true)', t);
  END LOOP;
END $do$;
GRANT SELECT, INSERT, UPDATE ON "dental_odontogram_versions", "dental_perio_charts", "dental_procedures" TO mv_app;

ALTER TABLE "prescriptions" DROP CONSTRAINT "prescriptions_template_chk";
ALTER TABLE "prescriptions" ADD CONSTRAINT "prescriptions_template_chk" CHECK ("template" IN ('GENERAL', 'DERMATOLOGY', 'DENTAL'));

ALTER TABLE "clinical_images" ADD COLUMN "toothFdi" SMALLINT;
ALTER TABLE "clinical_images" ADD CONSTRAINT "clinical_images_toothFdi_chk" CHECK ("toothFdi" IS NULL OR ("toothFdi" BETWEEN 11 AND 48 AND "toothFdi" % 10 BETWEEN 1 AND 8) OR ("toothFdi" BETWEEN 51 AND 85 AND "toothFdi" % 10 BETWEEN 1 AND 5));
CREATE INDEX "clinical_images_patientId_toothFdi_idx" ON "clinical_images"("patientId", "toothFdi");
ALTER TYPE "ClinicalImageType" ADD VALUE IF NOT EXISTS 'INTRAORAL';
ALTER TYPE "ClinicalImageType" ADD VALUE IF NOT EXISTS 'RADIOGRAPH';
