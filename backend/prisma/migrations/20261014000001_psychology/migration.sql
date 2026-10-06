-- Phase 10c: Clinical Psychology / Counselling (brief §7.4, §7.0.13).
-- 1. instrument_registry (created empty in Phase 2): gains the workspace, the instrument SD and
--    reliability for the RCI (with their source) and imported item text; seeded with every §8.3
--    instrument and its licence status (free ones enabled, the rest disabled). Item wording is
--    not seeded. Platform administrators edit it.
-- 2. instrument_administrations: numbers only (item responses by position, subscale sums or
--    external results), scored server-side; voided (with a reason) before signing, never
--    deleted, immutable once the encounter is signed.
-- 3. Clinical Treatment Plans and safety plans: versioned like diet / exercise plans; safety
--    plan reviews record "reviewed unchanged" in an encounter.
-- 4. psych_process_notes: application-encrypted; row-level security with NO bypass — only the
--    author, or a supervisor the author granted, can read a note; nobody else (other
--    clinicians, administrators, the patient, workers, exports) sees the rows.
-- rollback: DROP TABLE "psych_note_supervisions", "psych_process_notes", "psych_safety_plan_reviews",
--           "psych_safety_plan_versions", "psych_safety_plans", "psych_treatment_plan_versions",
--           "psych_treatment_plans", "instrument_administrations"; DELETE FROM "instrument_registry";
--           ALTER TABLE "instrument_registry" DROP COLUMN "workspace", DROP COLUMN "sd", DROP COLUMN "reliability",
--           DROP COLUMN "normsSource", DROP COLUMN "itemText", DROP CONSTRAINT "instrument_registry_rci_chk";
--           DROP TYPE "PsychPlanStatus"; DROP FUNCTION mv_psych_plan_version_guard(),
--           mv_instrument_administration_guard(), mv_psych_note_guard(), mv_psych_note_visible(text, text, text);
--           (and restore mv_resolve from 20261013000001)

ALTER TABLE "instrument_registry" ADD COLUMN "workspace" VARCHAR(20) NOT NULL DEFAULT 'GENERAL';
ALTER TABLE "instrument_registry" ALTER COLUMN "workspace" DROP DEFAULT;
ALTER TABLE "instrument_registry" ADD COLUMN "sd" DECIMAL(10,4);
ALTER TABLE "instrument_registry" ADD COLUMN "reliability" DECIMAL(6,5);
ALTER TABLE "instrument_registry" ADD COLUMN "normsSource" VARCHAR(300);
ALTER TABLE "instrument_registry" ADD COLUMN "itemText" JSONB;
ALTER TABLE "instrument_registry" ADD CONSTRAINT "instrument_registry_rci_chk"
  CHECK (("sd" IS NULL) = ("reliability" IS NULL) AND ("sd" IS NULL OR "normsSource" IS NOT NULL));
INSERT INTO "instrument_registry" ("id", "name", "version", "licenceStatus", "source", "enabled", "implementationStatus", "workspace", "updatedAt") VALUES
  ('phq9', 'PHQ-9', '1', 'FREE'::"InstrumentLicence", 'Kroenke 2001', true, 'SCORING', 'PSYCHOLOGY', CURRENT_TIMESTAMP),
  ('phq2', 'PHQ-2', '1', 'FREE'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', true, 'SCORING', 'PSYCHOLOGY', CURRENT_TIMESTAMP),
  ('gad7', 'GAD-7', '1', 'FREE'::"InstrumentLicence", 'Spitzer 2006', true, 'SCORING', 'PSYCHOLOGY', CURRENT_TIMESTAMP),
  ('gad2', 'GAD-2', '1', 'FREE'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', true, 'SCORING', 'PSYCHOLOGY', CURRENT_TIMESTAMP),
  ('audit', 'AUDIT', '1', 'FREE'::"InstrumentLicence", 'WHO', true, 'SCORING', 'PSYCHOLOGY', CURRENT_TIMESTAMP),
  ('auditc', 'AUDIT-C', '1', 'FREE'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', true, 'SCORING', 'PSYCHOLOGY', CURRENT_TIMESTAMP),
  ('epds', 'EPDS', '1', 'FREE'::"InstrumentLicence", 'Cox 1987', true, 'SCORING', 'PSYCHOLOGY', CURRENT_TIMESTAMP),
  ('dass21', 'DASS-21', '1', 'FREE'::"InstrumentLicence", 'Lovibond 1995', true, 'SCORING', 'PSYCHOLOGY', CURRENT_TIMESTAMP),
  ('k10', 'K10', '1', 'FREE'::"InstrumentLicence", 'Andrews & Slade 2001', true, 'SCORING', 'PSYCHOLOGY', CURRENT_TIMESTAMP),
  ('pcl5', 'PCL-5', '1', 'FREE'::"InstrumentLicence", 'US VA National Center for PTSD', true, 'SCORING', 'PSYCHOLOGY', CURRENT_TIMESTAMP),
  ('nrs_pain', 'NRS / VAS pain', '1', 'FREE'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', true, 'REGISTRY_ONLY', 'GENERAL', CURRENT_TIMESTAMP),
  ('pasi', 'PASI', '1', 'FREE'::"InstrumentLicence", 'Fredriksson & Pettersson 1978', true, 'REGISTRY_ONLY', 'DERMATOLOGY', CURRENT_TIMESTAMP),
  ('easi', 'EASI', '1', 'FREE'::"InstrumentLicence", 'Hanifin 2001', true, 'REGISTRY_ONLY', 'DERMATOLOGY', CURRENT_TIMESTAMP),
  ('scorad', 'SCORAD', '1', 'FREE'::"InstrumentLicence", 'ETFAD 1993', true, 'REGISTRY_ONLY', 'DERMATOLOGY', CURRENT_TIMESTAMP),
  ('salt', 'SALT', '1', 'FREE'::"InstrumentLicence", 'Olsen 2004', true, 'REGISTRY_ONLY', 'DERMATOLOGY', CURRENT_TIMESTAMP),
  ('vasi', 'VASI', '1', 'FREE'::"InstrumentLicence", 'Hamzavi 2004', true, 'REGISTRY_ONLY', 'DERMATOLOGY', CURRENT_TIMESTAMP),
  ('masi', 'MASI', '1', 'FREE'::"InstrumentLicence", 'Kimbrough-Green 1994', true, 'REGISTRY_ONLY', 'DERMATOLOGY', CURRENT_TIMESTAMP),
  ('mmasi', 'mMASI', '1', 'FREE'::"InstrumentLicence", 'Pandya 2011', true, 'REGISTRY_ONLY', 'DERMATOLOGY', CURRENT_TIMESTAMP),
  ('napsi', 'NAPSI', '1', 'FREE'::"InstrumentLicence", 'Rich & Scher 2003', true, 'REGISTRY_ONLY', 'DERMATOLOGY', CURRENT_TIMESTAMP),
  ('ihs4', 'IHS4', '1', 'FREE'::"InstrumentLicence", 'Zouboulis 2017', true, 'REGISTRY_ONLY', 'DERMATOLOGY', CURRENT_TIMESTAMP),
  ('uas7', 'UAS7', '1', 'FREE'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', true, 'REGISTRY_ONLY', 'DERMATOLOGY', CURRENT_TIMESTAMP),
  ('fitzpatrick', 'Fitzpatrick phototype', '1', 'FREE'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', true, 'REGISTRY_ONLY', 'DERMATOLOGY', CURRENT_TIMESTAMP),
  ('nrs2002', 'NRS-2002', '1', 'FREE'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', true, 'REGISTRY_ONLY', 'NUTRITION', CURRENT_TIMESTAMP),
  ('sga', 'SGA (Detsky)', '1', 'FREE'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', true, 'REGISTRY_ONLY', 'NUTRITION', CURRENT_TIMESTAMP),
  ('glim', 'GLIM', '1', 'FREE'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', true, 'REGISTRY_ONLY', 'NUTRITION', CURRENT_TIMESTAMP),
  ('idrs', 'IDRS', '1', 'FREE'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', true, 'REGISTRY_ONLY', 'NUTRITION', CURRENT_TIMESTAMP),
  ('dmft', 'DMFT / dmft', '1', 'FREE'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', true, 'REGISTRY_ONLY', 'DENTISTRY', CURRENT_TIMESTAMP),
  ('icdas2', 'ICDAS II', '1', 'FREE'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', true, 'REGISTRY_ONLY', 'DENTISTRY', CURRENT_TIMESTAMP),
  ('aap_efp_2017', '2017 AAP/EFP staging', '1', 'FREE'::"InstrumentLicence", 'Tonetti 2018', true, 'REGISTRY_ONLY', 'DENTISTRY', CURRENT_TIMESTAMP),
  ('miller_mobility', 'Miller mobility', '1', 'FREE'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', true, 'REGISTRY_ONLY', 'DENTISTRY', CURRENT_TIMESTAMP),
  ('glickman_furcation', 'Glickman furcation', '1', 'FREE'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', true, 'REGISTRY_ONLY', 'DENTISTRY', CURRENT_TIMESTAMP),
  ('angle', 'Angle classification', '1', 'FREE'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', true, 'REGISTRY_ONLY', 'DENTISTRY', CURRENT_TIMESTAMP),
  ('black', 'Black''s classification', '1', 'FREE'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', true, 'REGISTRY_ONLY', 'DENTISTRY', CURRENT_TIMESTAMP),
  ('kennedy', 'Kennedy classification', '1', 'FREE'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', true, 'REGISTRY_ONLY', 'DENTISTRY', CURRENT_TIMESTAMP),
  ('frankl', 'Frankl behaviour rating', '1', 'FREE'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', true, 'REGISTRY_ONLY', 'DENTISTRY', CURRENT_TIMESTAMP),
  ('koos', 'KOOS', '1', 'FREE'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', true, 'REGISTRY_ONLY', 'PHYSIOTHERAPY', CURRENT_TIMESTAMP),
  ('hoos', 'HOOS', '1', 'FREE'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', true, 'REGISTRY_ONLY', 'PHYSIOTHERAPY', CURRENT_TIMESTAMP),
  ('lefs', 'LEFS', '1', 'FREE'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', true, 'REGISTRY_ONLY', 'PHYSIOTHERAPY', CURRENT_TIMESTAMP),
  ('psfs', 'PSFS', '1', 'FREE'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', true, 'REGISTRY_ONLY', 'PHYSIOTHERAPY', CURRENT_TIMESTAMP),
  ('berg', 'Berg Balance', '1', 'FREE'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', true, 'REGISTRY_ONLY', 'PHYSIOTHERAPY', CURRENT_TIMESTAMP),
  ('tug', 'TUG', '1', 'FREE'::"InstrumentLicence", 'Shumway-Cook 2000', true, 'REGISTRY_ONLY', 'PHYSIOTHERAPY', CURRENT_TIMESTAMP),
  ('tenmwt', '10MWT', '1', 'FREE'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', true, 'REGISTRY_ONLY', 'PHYSIOTHERAPY', CURRENT_TIMESTAMP),
  ('sixmwt', '6MWT', '1', 'FREE'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', true, 'REGISTRY_ONLY', 'PHYSIOTHERAPY', CURRENT_TIMESTAMP),
  ('sts30', '30-s sit-to-stand', '1', 'FREE'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', true, 'REGISTRY_ONLY', 'PHYSIOTHERAPY', CURRENT_TIMESTAMP),
  ('barthel', 'Barthel Index', '1', 'FREE'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', true, 'REGISTRY_ONLY', 'PHYSIOTHERAPY', CURRENT_TIMESTAMP),
  ('mas', 'Modified Ashworth', '1', 'FREE'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', true, 'REGISTRY_ONLY', 'PHYSIOTHERAPY', CURRENT_TIMESTAMP),
  ('mmt', 'MMT / Oxford', '1', 'FREE'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', true, 'REGISTRY_ONLY', 'PHYSIOTHERAPY', CURRENT_TIMESTAMP),
  ('scoff', 'SCOFF', '1', 'PERMISSION_REQUIRED'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', false, 'REGISTRY_ONLY', 'NUTRITION', CURRENT_TIMESTAMP),
  ('mna_sf', 'MNA-SF', '1', 'PERMISSION_REQUIRED'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', false, 'REGISTRY_ONLY', 'NUTRITION', CURRENT_TIMESTAMP),
  ('must', 'MUST', '1', 'PERMISSION_REQUIRED'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', false, 'REGISTRY_ONLY', 'NUTRITION', CURRENT_TIMESTAMP),
  ('pasi_monetised', 'PASI (monetised use)', '1', 'PERMISSION_REQUIRED'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', false, 'REGISTRY_ONLY', 'DERMATOLOGY', CURRENT_TIMESTAMP),
  ('iotn', 'IOTN', '1', 'PERMISSION_REQUIRED'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', false, 'REGISTRY_ONLY', 'DENTISTRY', CURRENT_TIMESTAMP),
  ('par', 'PAR', '1', 'PERMISSION_REQUIRED'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', false, 'REGISTRY_ONLY', 'DENTISTRY', CURRENT_TIMESTAMP),
  ('ohip14', 'OHIP-14', '1', 'PERMISSION_REQUIRED'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', false, 'REGISTRY_ONLY', 'DENTISTRY', CURRENT_TIMESTAMP),
  ('core_om', 'CORE-OM', '1', 'PERMISSION_REQUIRED'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', false, 'REGISTRY_ONLY', 'PSYCHOLOGY', CURRENT_TIMESTAMP),
  ('ors_srs', 'ORS / SRS', '1', 'PERMISSION_REQUIRED'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', false, 'REGISTRY_ONLY', 'PSYCHOLOGY', CURRENT_TIMESTAMP),
  ('ybocs', 'Y-BOCS', '1', 'PERMISSION_REQUIRED'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', false, 'REGISTRY_ONLY', 'PSYCHOLOGY', CURRENT_TIMESTAMP),
  ('odi', 'ODI', '1', 'PERMISSION_REQUIRED'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', false, 'REGISTRY_ONLY', 'PHYSIOTHERAPY', CURRENT_TIMESTAMP),
  ('ndi', 'NDI', '1', 'PERMISSION_REQUIRED'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', false, 'REGISTRY_ONLY', 'PHYSIOTHERAPY', CURRENT_TIMESTAMP),
  ('dash', 'DASH / QuickDASH', '1', 'PERMISSION_REQUIRED'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', false, 'REGISTRY_ONLY', 'PHYSIOTHERAPY', CURRENT_TIMESTAMP),
  ('tfeq', 'Three-Factor Eating Questionnaire', '1', 'PERMISSION_REQUIRED'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', false, 'REGISTRY_ONLY', 'NUTRITION', CURRENT_TIMESTAMP),
  ('poem', 'POEM', '1', 'PERMISSION_REQUIRED'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', false, 'REGISTRY_ONLY', 'DERMATOLOGY', CURRENT_TIMESTAMP),
  ('dlqi', 'DLQI', '1', 'LICENSED'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', false, 'REGISTRY_ONLY', 'DERMATOLOGY', CURRENT_TIMESTAMP),
  ('pg_sga', 'PG-SGA', '1', 'LICENSED'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', false, 'REGISTRY_ONLY', 'NUTRITION', CURRENT_TIMESTAMP),
  ('mmse', 'MMSE / MMSE-2', '1', 'LICENSED'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', false, 'REGISTRY_ONLY', 'PSYCHOLOGY', CURRENT_TIMESTAMP),
  ('moca', 'MoCA', '1', 'LICENSED'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', false, 'REGISTRY_ONLY', 'PSYCHOLOGY', CURRENT_TIMESTAMP),
  ('bdi2', 'BDI-II', '1', 'LICENSED'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', false, 'REGISTRY_ONLY', 'PSYCHOLOGY', CURRENT_TIMESTAMP),
  ('bai', 'BAI', '1', 'LICENSED'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', false, 'REGISTRY_ONLY', 'PSYCHOLOGY', CURRENT_TIMESTAMP),
  ('wechsler_intelligence', 'WAIS / WISC / WPPSI', '1', 'LICENSED'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', false, 'REGISTRY_ONLY', 'PSYCHOLOGY', CURRENT_TIMESTAMP),
  ('wms', 'WMS', '1', 'LICENSED'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', false, 'REGISTRY_ONLY', 'PSYCHOLOGY', CURRENT_TIMESTAMP),
  ('mmpi', 'MMPI', '1', 'LICENSED'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', false, 'REGISTRY_ONLY', 'PSYCHOLOGY', CURRENT_TIMESTAMP),
  ('mcmi', 'MCMI', '1', 'LICENSED'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', false, 'REGISTRY_ONLY', 'PSYCHOLOGY', CURRENT_TIMESTAMP),
  ('pai', 'PAI', '1', 'LICENSED'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', false, 'REGISTRY_ONLY', 'PSYCHOLOGY', CURRENT_TIMESTAMP),
  ('neo_pi', 'NEO-PI', '1', 'LICENSED'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', false, 'REGISTRY_ONLY', 'PSYCHOLOGY', CURRENT_TIMESTAMP),
  ('conners', 'Conners', '1', 'LICENSED'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', false, 'REGISTRY_ONLY', 'PSYCHOLOGY', CURRENT_TIMESTAMP),
  ('vineland', 'Vineland', '1', 'LICENSED'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', false, 'REGISTRY_ONLY', 'PSYCHOLOGY', CURRENT_TIMESTAMP),
  ('ados2', 'ADOS-2', '1', 'LICENSED'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', false, 'REGISTRY_ONLY', 'PSYCHOLOGY', CURRENT_TIMESTAMP),
  ('womac', 'WOMAC', '1', 'LICENSED'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', false, 'REGISTRY_ONLY', 'PHYSIOTHERAPY', CURRENT_TIMESTAMP),
  ('sf36', 'SF-36 / SF-12', '1', 'LICENSED'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', false, 'REGISTRY_ONLY', 'GENERAL', CURRENT_TIMESTAMP),
  ('eq5d', 'EQ-5D', '1', 'LICENSED'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', false, 'REGISTRY_ONLY', 'GENERAL', CURRENT_TIMESTAMP),
  ('fim', 'FIM', '1', 'LICENSED'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', false, 'REGISTRY_ONLY', 'PHYSIOTHERAPY', CURRENT_TIMESTAMP),
  ('braden', 'Braden', '1', 'LICENSED'::"InstrumentLicence", 'Brief §8.3 (Build Spec Appendix A); citation to be recorded by the reviewer', false, 'REGISTRY_ONLY', 'GENERAL', CURRENT_TIMESTAMP)
ON CONFLICT ("id") DO NOTHING;

CREATE TABLE "instrument_administrations" (
  "id" UUID NOT NULL DEFAULT mv_uuidv7(),
  "hospitalId" TEXT NOT NULL,
  "patientId" TEXT NOT NULL,
  "encounterId" UUID NOT NULL,
  "instrumentId" VARCHAR(40) NOT NULL,
  "instrumentVersion" VARCHAR(20) NOT NULL,
  "mode" VARCHAR(10) NOT NULL,
  "responses" JSONB,
  "rawScore" DECIMAL(10,3),
  "derivedScores" JSONB NOT NULL DEFAULT '{}',
  "percentile" DECIMAL(6,2),
  "ciLow" DECIMAL(10,3),
  "ciHigh" DECIMAL(10,3),
  "severityBand" VARCHAR(40),
  "riskEscalation" BOOLEAN NOT NULL DEFAULT false,
  "interpretation" VARCHAR(1000),
  "clinicianNotes" VARCHAR(2000),
  "testDate" DATE NOT NULL,
  "ageAtTest" VARCHAR(10),
  "administeredBy" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "voidedAt" TIMESTAMPTZ(3),
  "voidedBy" TEXT,
  "voidReason" VARCHAR(300),
  CONSTRAINT "instrument_administrations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "instrument_administrations_mode_chk" CHECK ("mode" IN ('ITEMS', 'SUBSCALES', 'EXTERNAL')),
  CONSTRAINT "instrument_administrations_void_chk" CHECK (("voidedAt" IS NULL) = ("voidedBy" IS NULL) AND ("voidedAt" IS NULL) = ("voidReason" IS NULL))
);
CREATE INDEX "instrument_administrations_patient_idx" ON "instrument_administrations"("patientId", "instrumentId", "testDate");
CREATE INDEX "instrument_administrations_encounterId_idx" ON "instrument_administrations"("encounterId");
ALTER TABLE "instrument_administrations" ADD CONSTRAINT "instrument_administrations_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "instrument_administrations" ADD CONSTRAINT "instrument_administrations_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "instrument_administrations" ADD CONSTRAINT "instrument_administrations_encounterId_fkey" FOREIGN KEY ("encounterId") REFERENCES "encounters"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "instrument_administrations" ADD CONSTRAINT "instrument_administrations_instrumentId_fkey" FOREIGN KEY ("instrumentId") REFERENCES "instrument_registry"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE OR REPLACE FUNCTION mv_instrument_administration_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'instrument administrations are never deleted; void them instead' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD."voidedAt" IS NOT NULL OR NEW."voidedAt" IS NULL
     OR (to_jsonb(NEW) - 'voidedAt' - 'voidedBy' - 'voidReason') IS DISTINCT FROM (to_jsonb(OLD) - 'voidedAt' - 'voidedBy' - 'voidReason') THEN
    RAISE EXCEPTION 'instrument administration % can only be voided', OLD."id" USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF EXISTS (SELECT 1 FROM encounters e WHERE e."id" = OLD."encounterId" AND e."status" = 'SIGNED') THEN
    RAISE EXCEPTION 'instrument administration % belongs to a signed encounter', OLD."id" USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "instrument_administrations_guard" BEFORE UPDATE OR DELETE ON "instrument_administrations"
  FOR EACH ROW EXECUTE FUNCTION mv_instrument_administration_guard();

CREATE TYPE "PsychPlanStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'SUPERSEDED');

DO $do$
DECLARE kind text;
BEGIN
  FOREACH kind IN ARRAY ARRAY['treatment', 'safety'] LOOP
    EXECUTE format($t$
      CREATE TABLE "psych_%1$s_plans" (
        "id" UUID NOT NULL DEFAULT mv_uuidv7(),
        "hospitalId" TEXT NOT NULL,
        "patientId" TEXT NOT NULL,
        "currentVersionId" UUID,
        "createdBy" TEXT NOT NULL,
        "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMPTZ(3) NOT NULL,
        "version" INTEGER NOT NULL DEFAULT 1,
        CONSTRAINT "psych_%1$s_plans_pkey" PRIMARY KEY ("id")
      );
      CREATE UNIQUE INDEX "psych_%1$s_plans_hospitalId_patientId_key" ON "psych_%1$s_plans"("hospitalId", "patientId");
      CREATE INDEX "psych_%1$s_plans_patientId_idx" ON "psych_%1$s_plans"("patientId");
      ALTER TABLE "psych_%1$s_plans" ADD CONSTRAINT "psych_%1$s_plans_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
      ALTER TABLE "psych_%1$s_plans" ADD CONSTRAINT "psych_%1$s_plans_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
      CREATE TABLE "psych_%1$s_plan_versions" (
        "id" UUID NOT NULL DEFAULT mv_uuidv7(),
        "planId" UUID NOT NULL,
        "hospitalId" TEXT NOT NULL,
        "patientId" TEXT NOT NULL,
        "versionNo" INTEGER NOT NULL,
        "status" "PsychPlanStatus" NOT NULL DEFAULT 'DRAFT',
        "encounterId" UUID,
        "authorDoctorId" TEXT NOT NULL,
        "authorUserId" TEXT NOT NULL,
        "previousVersionId" UUID,
        "reasonForChange" VARCHAR(1000),
        "content" JSONB NOT NULL,
        "contentHash" CHAR(64),
        "publishedAt" TIMESTAMPTZ(3),
        "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMPTZ(3) NOT NULL,
        "version" INTEGER NOT NULL DEFAULT 1,
        CONSTRAINT "psych_%1$s_plan_versions_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "psych_%1$s_plan_versions_versionNo_chk" CHECK ("versionNo" >= 1),
        CONSTRAINT "psych_%1$s_plan_versions_published_chk" CHECK ("status" = 'DRAFT' OR ("publishedAt" IS NOT NULL AND "contentHash" IS NOT NULL)),
        CONSTRAINT "psych_%1$s_plan_versions_reason_chk" CHECK ("status" = 'DRAFT' OR "versionNo" = 1 OR char_length(btrim(coalesce("reasonForChange", ''))) >= 10)
      );
      CREATE UNIQUE INDEX "psych_%1$s_plan_versions_planId_versionNo_key" ON "psych_%1$s_plan_versions"("planId", "versionNo");
      CREATE UNIQUE INDEX "psych_%1$s_plan_versions_one_draft" ON "psych_%1$s_plan_versions"("planId") WHERE "status" = 'DRAFT';
      CREATE INDEX "psych_%1$s_plan_versions_patientId_idx" ON "psych_%1$s_plan_versions"("patientId");
      ALTER TABLE "psych_%1$s_plan_versions" ADD CONSTRAINT "psych_%1$s_plan_versions_planId_fkey" FOREIGN KEY ("planId") REFERENCES "psych_%1$s_plans"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
      ALTER TABLE "psych_%1$s_plan_versions" ADD CONSTRAINT "psych_%1$s_plan_versions_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
      ALTER TABLE "psych_%1$s_plan_versions" ADD CONSTRAINT "psych_%1$s_plan_versions_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
      ALTER TABLE "psych_%1$s_plan_versions" ADD CONSTRAINT "psych_%1$s_plan_versions_encounterId_fkey" FOREIGN KEY ("encounterId") REFERENCES "encounters"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
      ALTER TABLE "psych_%1$s_plan_versions" ADD CONSTRAINT "psych_%1$s_plan_versions_authorDoctorId_fkey" FOREIGN KEY ("authorDoctorId") REFERENCES "doctors"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
      ALTER TABLE "psych_%1$s_plan_versions" ADD CONSTRAINT "psych_%1$s_plan_versions_previousVersionId_fkey" FOREIGN KEY ("previousVersionId") REFERENCES "psych_%1$s_plan_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
      ALTER TABLE "psych_%1$s_plans" ADD CONSTRAINT "psych_%1$s_plans_currentVersionId_fkey" FOREIGN KEY ("currentVersionId") REFERENCES "psych_%1$s_plan_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
    $t$, kind);
  END LOOP;
END $do$;

CREATE OR REPLACE FUNCTION mv_psych_plan_version_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'plan versions are never deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD."status" = 'SUPERSEDED' THEN
    RAISE EXCEPTION 'plan version % is superseded and immutable', OLD."id" USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD."status" = 'PUBLISHED' THEN
    IF NEW."status" IS DISTINCT FROM 'SUPERSEDED'
       OR (to_jsonb(NEW) - 'status' - 'updatedAt') IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'updatedAt') THEN
      RAISE EXCEPTION 'published plan version % is immutable', OLD."id" USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "psych_treatment_plan_versions_guard" BEFORE UPDATE OR DELETE ON "psych_treatment_plan_versions"
  FOR EACH ROW EXECUTE FUNCTION mv_psych_plan_version_guard();
CREATE TRIGGER "psych_safety_plan_versions_guard" BEFORE UPDATE OR DELETE ON "psych_safety_plan_versions"
  FOR EACH ROW EXECUTE FUNCTION mv_psych_plan_version_guard();

-- A safety plan reviewed (unchanged) in an encounter.
CREATE TABLE "psych_safety_plan_reviews" (
  "id" UUID NOT NULL DEFAULT mv_uuidv7(),
  "hospitalId" TEXT NOT NULL,
  "patientId" TEXT NOT NULL,
  "encounterId" UUID NOT NULL,
  "planVersionId" UUID NOT NULL,
  "reviewedBy" TEXT NOT NULL,
  "reviewedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "psych_safety_plan_reviews_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "psych_safety_plan_reviews_encounter_key" ON "psych_safety_plan_reviews"("encounterId", "planVersionId");
ALTER TABLE "psych_safety_plan_reviews" ADD CONSTRAINT "psych_safety_plan_reviews_encounterId_fkey" FOREIGN KEY ("encounterId") REFERENCES "encounters"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "psych_safety_plan_reviews" ADD CONSTRAINT "psych_safety_plan_reviews_planVersionId_fkey" FOREIGN KEY ("planVersionId") REFERENCES "psych_safety_plan_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "psych_safety_plan_reviews" ADD CONSTRAINT "psych_safety_plan_reviews_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "psych_safety_plan_reviews" ADD CONSTRAINT "psych_safety_plan_reviews_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- RLS for clinical psychology rows: read by the hospital, the patient and an authorised clinician.
DO $do$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['instrument_administrations', 'psych_treatment_plans', 'psych_treatment_plan_versions',
                           'psych_safety_plans', 'psych_safety_plan_versions', 'psych_safety_plan_reviews'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY "tenant_isolation" ON %I
      USING (mv_bypass() OR "hospitalId" = mv_ctx('hospital_id')
             OR "patientId" = mv_ctx('patient_id') OR "patientId" = mv_ctx('authorized_patient_id'))
      WITH CHECK (mv_bypass() OR "hospitalId" = mv_ctx('hospital_id'))$p$, t);
    EXECUTE format('CREATE POLICY "definer_read" ON %I FOR SELECT TO mv_definer USING (true)', t);
  END LOOP;
END $do$;
GRANT SELECT, INSERT, UPDATE ON "instrument_administrations", "psych_treatment_plans", "psych_treatment_plan_versions",
  "psych_safety_plans", "psych_safety_plan_versions" TO mv_app;
GRANT SELECT, INSERT ON "psych_safety_plan_reviews" TO mv_app;
GRANT SELECT ("id", "hospitalId", "patientId") ON "psych_treatment_plans", "psych_safety_plans" TO mv_definer;

-- ── psychotherapy process notes: author (and granted supervisor) only, no bypass ──
CREATE TABLE "psych_note_supervisions" (
  "id" UUID NOT NULL DEFAULT mv_uuidv7(),
  "authorUserId" TEXT NOT NULL,
  "supervisorUserId" TEXT NOT NULL,
  "hospitalId" TEXT NOT NULL,
  "grantedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "revokedAt" TIMESTAMPTZ(3),
  CONSTRAINT "psych_note_supervisions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "psych_note_supervisions_self_chk" CHECK ("authorUserId" <> "supervisorUserId")
);
CREATE INDEX "psych_note_supervisions_author_idx" ON "psych_note_supervisions"("authorUserId", "supervisorUserId");
ALTER TABLE "psych_note_supervisions" ADD CONSTRAINT "psych_note_supervisions_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "psych_note_supervisions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "psych_note_supervisions" FORCE ROW LEVEL SECURITY;
-- The author grants and revokes; the supervisor can see the grant.
CREATE POLICY "author_or_supervisor" ON "psych_note_supervisions"
  USING ("authorUserId" = mv_ctx('user_id') OR "supervisorUserId" = mv_ctx('user_id'))
  WITH CHECK ("authorUserId" = mv_ctx('user_id'));
CREATE POLICY "definer_read" ON "psych_note_supervisions" FOR SELECT TO mv_definer USING (true);
GRANT SELECT, INSERT, UPDATE ON "psych_note_supervisions" TO mv_app;
GRANT SELECT ON "psych_note_supervisions" TO mv_definer;

CREATE TABLE "psych_process_notes" (
  "id" UUID NOT NULL DEFAULT mv_uuidv7(),
  "hospitalId" TEXT NOT NULL,
  "patientId" TEXT NOT NULL,
  "encounterId" UUID NOT NULL,
  "authorUserId" TEXT NOT NULL,
  "ciphertext" BYTEA NOT NULL,
  "keyId" VARCHAR(40) NOT NULL,
  "lockedAt" TIMESTAMPTZ(3),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  CONSTRAINT "psych_process_notes_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "psych_process_notes_encounter_author_key" ON "psych_process_notes"("encounterId", "authorUserId");
CREATE INDEX "psych_process_notes_author_patient_idx" ON "psych_process_notes"("authorUserId", "patientId");
ALTER TABLE "psych_process_notes" ADD CONSTRAINT "psych_process_notes_encounterId_fkey" FOREIGN KEY ("encounterId") REFERENCES "encounters"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "psych_process_notes" ADD CONSTRAINT "psych_process_notes_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "psych_process_notes" ADD CONSTRAINT "psych_process_notes_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE OR REPLACE FUNCTION mv_psych_note_visible(author text, viewer text, hospital text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT viewer IS NOT NULL AND (author = viewer OR EXISTS (
    SELECT 1 FROM psych_note_supervisions s
    WHERE s."authorUserId" = author AND s."supervisorUserId" = viewer AND s."hospitalId" = hospital AND s."revokedAt" IS NULL))
$$;
ALTER FUNCTION mv_psych_note_visible(text, text, text) OWNER TO mv_definer;
GRANT EXECUTE ON FUNCTION mv_psych_note_visible(text, text, text) TO mv_app;

ALTER TABLE "psych_process_notes" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "psych_process_notes" FORCE ROW LEVEL SECURITY;
-- No mv_bypass(), no definer policy: only the author (or a granted supervisor, read-only) at that hospital.
CREATE POLICY "author_read" ON "psych_process_notes" FOR SELECT
  USING ("hospitalId" = mv_ctx('hospital_id') AND mv_psych_note_visible("authorUserId", mv_ctx('user_id'), "hospitalId"));
CREATE POLICY "author_insert" ON "psych_process_notes" FOR INSERT
  WITH CHECK ("authorUserId" = mv_ctx('user_id') AND "hospitalId" = mv_ctx('hospital_id'));
CREATE POLICY "author_update" ON "psych_process_notes" FOR UPDATE
  USING ("authorUserId" = mv_ctx('user_id') AND "hospitalId" = mv_ctx('hospital_id'))
  WITH CHECK ("authorUserId" = mv_ctx('user_id') AND "hospitalId" = mv_ctx('hospital_id'));
GRANT SELECT, INSERT, UPDATE ON "psych_process_notes" TO mv_app;

CREATE OR REPLACE FUNCTION mv_psych_note_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'process notes are never deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD."lockedAt" IS NOT NULL THEN
    RAISE EXCEPTION 'process note % is locked (its encounter is signed)', OLD."id" USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW."authorUserId" IS DISTINCT FROM OLD."authorUserId" OR NEW."encounterId" IS DISTINCT FROM OLD."encounterId"
     OR NEW."patientId" IS DISTINCT FROM OLD."patientId" OR NEW."hospitalId" IS DISTINCT FROM OLD."hospitalId" THEN
    RAISE EXCEPTION 'process note % cannot move', OLD."id" USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "psych_process_notes_guard" BEFORE UPDATE OR DELETE ON "psych_process_notes"
  FOR EACH ROW EXECUTE FUNCTION mv_psych_note_guard();

-- Resource resolution for psychology plans (the rest unchanged from 20261013000001).
CREATE OR REPLACE FUNCTION mv_resolve(kind text, rid text)
RETURNS TABLE (hospital_id text, patient_id text, doctor_id text, extra text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  CASE kind
    WHEN 'appointment' THEN RETURN QUERY SELECT a."hospitalId", a."patientId", a."doctorId", a."status"::text FROM appointments a WHERE a."id" = rid;
    WHEN 'prescription' THEN RETURN QUERY SELECT r."hospitalId", r."patientId", r."doctorId", NULL::text FROM prescriptions r WHERE r."id" = rid;
    WHEN 'consultation_note' THEN RETURN QUERY SELECT r."hospitalId", r."patientId", r."doctorId", NULL::text FROM consultation_notes r WHERE r."id" = rid;
    WHEN 'invoice' THEN RETURN QUERY SELECT r."hospitalId", r."patientId", r."doctorId", NULL::text FROM invoices r WHERE r."id" = rid;
    WHEN 'lab_order' THEN RETURN QUERY SELECT r."hospitalId", r."patientId", r."doctorId", NULL::text FROM lab_orders r WHERE r."id" = rid;
    WHEN 'lab_report' THEN RETURN QUERY SELECT r."hospitalId", r."patientId", NULL::text, r."labOrderId" FROM lab_reports r WHERE r."id" = rid;
    WHEN 'bed_admission' THEN RETURN QUERY SELECT r."hospitalId", r."patientId", NULL::text, NULL::text FROM bed_admissions r WHERE r."id" = rid;
    WHEN 'medical_record' THEN RETURN QUERY SELECT NULL::text, r."patientId", NULL::text, NULL::text FROM medical_records r WHERE r."id" = rid;
    WHEN 'medication_reminder' THEN RETURN QUERY SELECT NULL::text, r."patientId", NULL::text, NULL::text FROM medication_reminders r WHERE r."id" = rid;
    WHEN 'rating' THEN RETURN QUERY SELECT r."hospitalId", r."patientId", r."doctorId", NULL::text FROM ratings r WHERE r."id" = rid;
    WHEN 'break_glass' THEN RETURN QUERY SELECT r."hospitalId", r."patientId", NULL::text, r."actorUserId" FROM break_glass_sessions r WHERE r."id"::text = rid;
    WHEN 'consent_grant' THEN RETURN QUERY SELECT r."granteeHospitalId", r."patientId", NULL::text, r."granteeUserId" FROM consent_grants r WHERE r."id"::text = rid;
    WHEN 'bed' THEN RETURN QUERY SELECT r."hospitalId", NULL::text, NULL::text, NULL::text FROM beds r WHERE r."id" = rid;
    WHEN 'ward' THEN RETURN QUERY SELECT r."hospitalId", NULL::text, NULL::text, NULL::text FROM wards r WHERE r."id" = rid;
    WHEN 'pharmacy_item' THEN RETURN QUERY SELECT r."hospitalId", NULL::text, NULL::text, NULL::text FROM pharmacy_items r WHERE r."id" = rid;
    WHEN 'insurance_claim' THEN RETURN QUERY SELECT r."hospitalId", NULL::text, NULL::text, NULL::text FROM insurance_claims r WHERE r."id" = rid;
    WHEN 'department' THEN RETURN QUERY SELECT r."hospitalId", NULL::text, NULL::text, NULL::text FROM hospital_departments r WHERE r."id" = rid;
    WHEN 'doctor_invite' THEN RETURN QUERY SELECT r."hospitalId", NULL::text, NULL::text, NULL::text FROM doctor_invites r WHERE r."id" = rid;
    WHEN 'staff' THEN RETURN QUERY SELECT r."hospitalId", NULL::text, NULL::text, NULL::text FROM hospital_staff r WHERE r."id" = rid;
    WHEN 'clinical_document' THEN RETURN QUERY SELECT r."hospitalId", r."patientId", NULL::text, r."source"::text FROM clinical_documents r WHERE r."id"::text = rid AND r."deletedAt" IS NULL;
    WHEN 'clinical_image' THEN RETURN QUERY SELECT r."hospitalId", r."patientId", NULL::text, r."showToPatient"::text FROM clinical_images r WHERE r."id"::text = rid AND r."deletedAt" IS NULL;
    WHEN 'erasure_request' THEN RETURN QUERY SELECT r."hospitalId", r."patientId", NULL::text, r."status"::text FROM erasure_requests r WHERE r."id"::text = rid;
    WHEN 'encounter' THEN RETURN QUERY SELECT r."hospitalId", r."patientId", r."clinicianId", r."status"::text FROM encounters r WHERE r."id"::text = rid;
    WHEN 'follow_up' THEN RETURN QUERY SELECT r."hospitalId", r."patientId", NULL::text, r."status"::text FROM follow_ups r WHERE r."id"::text = rid;
    WHEN 'patient_allergy' THEN RETURN QUERY SELECT r."hospitalId", r."patientId", NULL::text, r."active"::text FROM patient_allergies r WHERE r."id"::text = rid;
    WHEN 'diet_plan' THEN RETURN QUERY SELECT r."hospitalId", r."patientId", NULL::text, NULL::text FROM nutrition_diet_plans r WHERE r."id"::text = rid;
    WHEN 'rehab_plan' THEN RETURN QUERY SELECT r."hospitalId", r."patientId", NULL::text, NULL::text FROM physio_rehab_plans r WHERE r."id"::text = rid;
    WHEN 'psych_treatment_plan' THEN RETURN QUERY SELECT r."hospitalId", r."patientId", NULL::text, NULL::text FROM psych_treatment_plans r WHERE r."id"::text = rid;
    WHEN 'psych_safety_plan' THEN RETURN QUERY SELECT r."hospitalId", r."patientId", NULL::text, NULL::text FROM psych_safety_plans r WHERE r."id"::text = rid;
    ELSE RAISE EXCEPTION 'mv_resolve: unknown kind %', kind;
  END CASE;
END $$;
