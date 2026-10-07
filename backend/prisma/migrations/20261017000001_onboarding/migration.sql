-- Phase 10f: clinician onboarding → workspace routing (brief §7.0.1) and application documents (N-32).
-- 1. specialty_workspace_map: the controlled specialty → workspace map, seeded with the brief's
--    rule set for every specialty in the controlled list (plus the brief's named specialties),
--    editable by platform administrators only (audited in the API). Lookups are case-insensitive
--    on a normalised key; an unmapped specialty fails closed to GENERAL.
-- 2. doctors gain the onboarding fields the first-login wizard collects (HPR ID, subspecialty,
--    consultation modes), the signature as a file in the encrypted file store, and when the
--    wizard was submitted for the hospital's verification.
-- 3. application_documents: documents uploaded with a doctor's onboarding or a hospital / practice
--    application (registration certificates …), stored in the file store; withdrawn, never deleted.
-- rollback: DROP POLICY "platform_review_application_files" ON "file_objects"; DROP TABLE "application_documents", "specialty_workspace_map"; DROP FUNCTION mv_application_document_guard();
--           ALTER TABLE "doctors" DROP COLUMN "hprId", DROP COLUMN "subspecialty", DROP COLUMN "consultationModes",
--             DROP COLUMN "signatureFileId", DROP COLUMN "onboardingSubmittedAt";
--           (added "specializations" rows can stay: reference data)

CREATE TABLE "specialty_workspace_map" (
  "id" UUID NOT NULL DEFAULT mv_uuidv7(),
  "specialty" VARCHAR(200) NOT NULL,
  "specialtyKey" VARCHAR(200) NOT NULL,
  "workspace" "Workspace" NOT NULL,
  "seeded" BOOLEAN NOT NULL DEFAULT false,
  "updatedBy" TEXT,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "version" INTEGER NOT NULL DEFAULT 1,
  CONSTRAINT "specialty_workspace_map_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "specialty_workspace_map_key_chk" CHECK ("specialtyKey" = lower(btrim("specialty")) AND "specialtyKey" <> '')
);
CREATE UNIQUE INDEX "specialty_workspace_map_specialtyKey_key" ON "specialty_workspace_map"("specialtyKey");

-- The brief's named specialties join the controlled list (reference data).
INSERT INTO "specializations" ("id", "name")
SELECT mv_uuidv7()::text, n FROM unnest(ARRAY[
  'Nutrition', 'Dietetics', 'Clinical Nutrition', 'Dietitian',
  'Dermatology', 'Dermatology, Venereology & Leprosy', 'Cosmetology',
  'Dentistry', 'Orthodontics', 'Periodontics', 'Conservative Dentistry & Endodontics', 'Prosthodontics',
  'Pedodontics', 'Oral & Maxillofacial Surgery', 'Oral Medicine & Radiology',
  'Clinical Psychology', 'Counselling Psychology', 'Mental Health Counselling', 'Psychiatry',
  'Physiotherapy', 'Rehabilitation', 'Sports Physiotherapy', 'Neuro Physiotherapy', 'Orthopaedic Physiotherapy',
  'Cardio-pulmonary Physiotherapy'
]) AS n
ON CONFLICT ("name") DO NOTHING;

-- Seed: the brief's rule (§7.0.1) applied to every specialty in the controlled list. Psychiatry is
-- GENERAL (psychiatrists prescribe); everything not matched is GENERAL.
INSERT INTO "specialty_workspace_map" ("specialty", "specialtyKey", "workspace", "seeded")
SELECT s."name", lower(btrim(s."name")),
  (CASE
     WHEN s."name" ~* '\mpsychiatr' THEN 'GENERAL'
     WHEN s."name" ~* '\m(nutrition|dietetics?|dietitian|dietician)\M' THEN 'NUTRITION'
     WHEN s."name" ~* '\m(dermatolog|venereolog|leprosy|cosmetolog)' THEN 'DERMATOLOGY'
     WHEN s."name" ~* '\m(dentist|dental|oral|orthodont|periodont|endodont|prosthodont|pedodont|omfs|maxillofacial)' THEN 'DENTISTRY'
     WHEN s."name" ~* '\m(clinical psycholog|counsell?ing psycholog|mental health counsel)' THEN 'PSYCHOLOGY'
     WHEN s."name" ~* '\m(physiotherap|rehabilitation)' THEN 'PHYSIOTHERAPY'
     ELSE 'GENERAL'
   END)::"Workspace",
  true
FROM "specializations" s
WHERE btrim(s."name") <> ''
ON CONFLICT ("specialtyKey") DO NOTHING;

GRANT SELECT, INSERT, UPDATE ON "specialty_workspace_map" TO mv_app;

ALTER TABLE "doctors" ADD COLUMN "hprId" VARCHAR(30);
ALTER TABLE "doctors" ADD COLUMN "subspecialty" VARCHAR(200);
ALTER TABLE "doctors" ADD COLUMN "consultationModes" TEXT[] NOT NULL DEFAULT ARRAY['IN_PERSON']::TEXT[];
ALTER TABLE "doctors" ADD COLUMN "signatureFileId" UUID;
ALTER TABLE "doctors" ADD COLUMN "onboardingSubmittedAt" TIMESTAMPTZ(3);
ALTER TABLE "doctors" ADD CONSTRAINT "doctors_consultationModes_chk" CHECK ("consultationModes" <@ ARRAY['IN_PERSON', 'TELE']::TEXT[]);
ALTER TABLE "doctors" ADD CONSTRAINT "doctors_signatureFileId_fkey" FOREIGN KEY ("signatureFileId") REFERENCES "file_objects"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE UNIQUE INDEX "doctors_signatureFileId_key" ON "doctors"("signatureFileId");

CREATE TABLE "application_documents" (
  "id" UUID NOT NULL DEFAULT mv_uuidv7(),
  "hospitalId" TEXT NOT NULL,
  "doctorId" TEXT,
  "ownerType" VARCHAR(10) NOT NULL,
  "kind" VARCHAR(40) NOT NULL,
  "fileId" UUID NOT NULL,
  "uploadedBy" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "withdrawnAt" TIMESTAMPTZ(3),
  "withdrawnBy" TEXT,
  "version" INTEGER NOT NULL DEFAULT 1,
  CONSTRAINT "application_documents_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "application_documents_owner_chk" CHECK (("ownerType" = 'DOCTOR') = ("doctorId" IS NOT NULL) AND "ownerType" IN ('DOCTOR', 'HOSPITAL')),
  CONSTRAINT "application_documents_kind_chk" CHECK ("kind" IN (
    'REGISTRATION_CERTIFICATE', 'DEGREE_CERTIFICATE', 'IDENTITY_PROOF',
    'ESTABLISHMENT_REGISTRATION', 'OWNERSHIP_PROOF', 'OTHER')),
  CONSTRAINT "application_documents_withdrawn_chk" CHECK (("withdrawnAt" IS NULL) = ("withdrawnBy" IS NULL))
);
CREATE UNIQUE INDEX "application_documents_fileId_key" ON "application_documents"("fileId");
CREATE INDEX "application_documents_hospitalId_idx" ON "application_documents"("hospitalId");
CREATE INDEX "application_documents_doctorId_idx" ON "application_documents"("doctorId");
ALTER TABLE "application_documents" ADD CONSTRAINT "application_documents_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "application_documents" ADD CONSTRAINT "application_documents_doctorId_fkey" FOREIGN KEY ("doctorId") REFERENCES "doctors"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "application_documents" ADD CONSTRAINT "application_documents_fileId_fkey" FOREIGN KEY ("fileId") REFERENCES "file_objects"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Withdrawn, never deleted; nothing but the withdrawal changes.
CREATE OR REPLACE FUNCTION mv_application_document_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'application documents are never deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW."hospitalId" IS DISTINCT FROM OLD."hospitalId" OR NEW."doctorId" IS DISTINCT FROM OLD."doctorId"
     OR NEW."ownerType" IS DISTINCT FROM OLD."ownerType" OR NEW."kind" IS DISTINCT FROM OLD."kind"
     OR NEW."fileId" IS DISTINCT FROM OLD."fileId" OR NEW."uploadedBy" IS DISTINCT FROM OLD."uploadedBy"
     OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" OR OLD."withdrawnAt" IS NOT NULL THEN
    RAISE EXCEPTION 'application document % can only be withdrawn', OLD."id" USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "application_documents_guard" BEFORE UPDATE OR DELETE ON "application_documents"
  FOR EACH ROW EXECUTE FUNCTION mv_application_document_guard();

ALTER TABLE "application_documents" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "application_documents" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "application_documents"
  USING (mv_bypass() OR "hospitalId" = mv_ctx('hospital_id'))
  WITH CHECK (mv_bypass() OR "hospitalId" = mv_ctx('hospital_id'));
GRANT SELECT, INSERT, UPDATE ON "application_documents" TO mv_app;

-- Platform administrators review applications: they read these documents (and only the files
-- behind them), never clinical data. Read-only; uploads stay with the applicant's tenant.
CREATE POLICY "platform_review" ON "application_documents" FOR SELECT
  USING (mv_ctx('role') IN ('platform_admin', 'super_admin'));
CREATE POLICY "platform_review_application_files" ON "file_objects" FOR SELECT
  USING (mv_ctx('role') IN ('platform_admin', 'super_admin')
         AND EXISTS (SELECT 1 FROM "application_documents" d WHERE d."fileId" = "file_objects"."id"));
