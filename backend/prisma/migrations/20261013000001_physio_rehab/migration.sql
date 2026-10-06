-- Phase 10b: Physiotherapy & Rehabilitation (brief §7.5).
-- Rehabilitation plans mirror diet plans: patient-level per hospital, a pointer to the current
-- published version, published versions immutable (only PUBLISHED → SUPERSEDED), never deleted,
-- a reason for every version after the first. Precautions are patient-level and carried to
-- every session; they are ended (with who, when and why), never deleted or rewritten. Hospitals
-- may add their own exercises next to the code-defined generic library.
-- rollback: DROP TABLE "physio_precautions", "physio_exercises", "physio_rehab_plan_versions", "physio_rehab_plans";
--           DROP TYPE "RehabPlanStatus"; DROP FUNCTION mv_rehab_plan_version_guard(), mv_physio_precaution_guard();
--           (and restore mv_resolve from 20261011000001)

CREATE TYPE "RehabPlanStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'SUPERSEDED');

CREATE TABLE "physio_rehab_plans" (
  "id" UUID NOT NULL DEFAULT mv_uuidv7(),
  "hospitalId" TEXT NOT NULL,
  "patientId" TEXT NOT NULL,
  "currentVersionId" UUID,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  CONSTRAINT "physio_rehab_plans_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "physio_rehab_plans_hospitalId_patientId_key" ON "physio_rehab_plans"("hospitalId", "patientId");
CREATE INDEX "physio_rehab_plans_patientId_idx" ON "physio_rehab_plans"("patientId");
ALTER TABLE "physio_rehab_plans" ADD CONSTRAINT "physio_rehab_plans_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "physio_rehab_plans" ADD CONSTRAINT "physio_rehab_plans_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "physio_rehab_plan_versions" (
  "id" UUID NOT NULL DEFAULT mv_uuidv7(),
  "planId" UUID NOT NULL,
  "hospitalId" TEXT NOT NULL,
  "patientId" TEXT NOT NULL,
  "versionNo" INTEGER NOT NULL,
  "status" "RehabPlanStatus" NOT NULL DEFAULT 'DRAFT',
  "encounterId" UUID,
  "authorDoctorId" TEXT NOT NULL,
  "authorUserId" TEXT NOT NULL,
  "previousVersionId" UUID,
  "reasonForChange" VARCHAR(1000),
  "content" JSONB NOT NULL,
  -- What the checks saw at publication (precautions, red flags, findings).
  "safety" JSONB,
  "contentHash" CHAR(64),
  "publishedAt" TIMESTAMPTZ(3),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  CONSTRAINT "physio_rehab_plan_versions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "physio_rehab_plan_versions_versionNo_chk" CHECK ("versionNo" >= 1),
  CONSTRAINT "physio_rehab_plan_versions_published_chk" CHECK (
    "status" = 'DRAFT' OR ("publishedAt" IS NOT NULL AND "contentHash" IS NOT NULL AND "safety" IS NOT NULL)),
  CONSTRAINT "physio_rehab_plan_versions_reason_chk" CHECK (
    "status" = 'DRAFT' OR "versionNo" = 1 OR char_length(btrim(coalesce("reasonForChange", ''))) >= 10)
);
CREATE UNIQUE INDEX "physio_rehab_plan_versions_planId_versionNo_key" ON "physio_rehab_plan_versions"("planId", "versionNo");
CREATE UNIQUE INDEX "physio_rehab_plan_versions_one_draft" ON "physio_rehab_plan_versions"("planId") WHERE "status" = 'DRAFT';
CREATE INDEX "physio_rehab_plan_versions_patientId_idx" ON "physio_rehab_plan_versions"("patientId");
ALTER TABLE "physio_rehab_plan_versions" ADD CONSTRAINT "physio_rehab_plan_versions_planId_fkey" FOREIGN KEY ("planId") REFERENCES "physio_rehab_plans"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "physio_rehab_plan_versions" ADD CONSTRAINT "physio_rehab_plan_versions_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "physio_rehab_plan_versions" ADD CONSTRAINT "physio_rehab_plan_versions_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "physio_rehab_plan_versions" ADD CONSTRAINT "physio_rehab_plan_versions_encounterId_fkey" FOREIGN KEY ("encounterId") REFERENCES "encounters"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "physio_rehab_plan_versions" ADD CONSTRAINT "physio_rehab_plan_versions_authorDoctorId_fkey" FOREIGN KEY ("authorDoctorId") REFERENCES "doctors"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "physio_rehab_plan_versions" ADD CONSTRAINT "physio_rehab_plan_versions_previousVersionId_fkey" FOREIGN KEY ("previousVersionId") REFERENCES "physio_rehab_plan_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "physio_rehab_plans" ADD CONSTRAINT "physio_rehab_plans_currentVersionId_fkey" FOREIGN KEY ("currentVersionId") REFERENCES "physio_rehab_plan_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE OR REPLACE FUNCTION mv_rehab_plan_version_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'rehabilitation plan versions are never deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD."status" = 'SUPERSEDED' THEN
    RAISE EXCEPTION 'rehabilitation plan version % is superseded and immutable', OLD."id" USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD."status" = 'PUBLISHED' THEN
    IF NEW."status" IS DISTINCT FROM 'SUPERSEDED'
       OR (to_jsonb(NEW) - 'status' - 'updatedAt') IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'updatedAt') THEN
      RAISE EXCEPTION 'published rehabilitation plan version % is immutable', OLD."id" USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "physio_rehab_plan_versions_guard" BEFORE UPDATE OR DELETE ON "physio_rehab_plan_versions"
  FOR EACH ROW EXECUTE FUNCTION mv_rehab_plan_version_guard();

-- A hospital's own exercises (the generic library is code: clinical-core EXERCISE_LIBRARY).
CREATE TABLE "physio_exercises" (
  "id" UUID NOT NULL DEFAULT mv_uuidv7(),
  "hospitalId" TEXT NOT NULL,
  "createdBy" TEXT NOT NULL,
  "name" VARCHAR(120) NOT NULL,
  "region" VARCHAR(20) NOT NULL,
  "category" VARCHAR(20) NOT NULL,
  "tags" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "dosage" JSONB NOT NULL,
  "instructions" VARCHAR(1000) NOT NULL,
  "archivedAt" TIMESTAMPTZ(3),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  CONSTRAINT "physio_exercises_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "physio_exercises_hospitalId_idx" ON "physio_exercises"("hospitalId");
ALTER TABLE "physio_exercises" ADD CONSTRAINT "physio_exercises_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Precautions & contraindications, carried to every session until they lapse or are ended.
CREATE TABLE "physio_precautions" (
  "id" UUID NOT NULL DEFAULT mv_uuidv7(),
  "hospitalId" TEXT NOT NULL,
  "patientId" TEXT NOT NULL,
  "type" VARCHAR(40) NOT NULL,
  "weightBearing" VARCHAR(8),
  "weightBearingPct" INTEGER,
  "region" VARCHAR(20),
  "side" VARCHAR(10),
  "details" VARCHAR(300),
  "until" DATE,
  "sourceEncounterId" UUID NOT NULL,
  "recordedBy" TEXT NOT NULL,
  "recordedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "endedAt" TIMESTAMPTZ(3),
  "endedBy" TEXT,
  "endReason" VARCHAR(300),
  CONSTRAINT "physio_precautions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "physio_precautions_type_chk" CHECK ("type" IN ('WEIGHT_BEARING', 'ROM_RESTRICTION', 'SPINAL', 'STERNAL',
    'FRACTURE_RISK_OSTEOPOROSIS', 'BONE_METASTASES', 'DVT_RISK', 'DVT_ACTIVE', 'RECENT_GRAFT')),
  CONSTRAINT "physio_precautions_wb_chk" CHECK (("type" = 'WEIGHT_BEARING') = ("weightBearing" IS NOT NULL)),
  CONSTRAINT "physio_precautions_pct_chk" CHECK (("weightBearing" = 'PWB') = ("weightBearingPct" IS NOT NULL)
    AND ("weightBearingPct" IS NULL OR "weightBearingPct" BETWEEN 1 AND 99)),
  CONSTRAINT "physio_precautions_ended_chk" CHECK (("endedAt" IS NULL) = ("endedBy" IS NULL)
    AND ("endedAt" IS NULL) = ("endReason" IS NULL))
);
CREATE INDEX "physio_precautions_patientId_idx" ON "physio_precautions"("patientId", "endedAt");
ALTER TABLE "physio_precautions" ADD CONSTRAINT "physio_precautions_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "physio_precautions" ADD CONSTRAINT "physio_precautions_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "physio_precautions" ADD CONSTRAINT "physio_precautions_sourceEncounterId_fkey" FOREIGN KEY ("sourceEncounterId") REFERENCES "encounters"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE OR REPLACE FUNCTION mv_physio_precaution_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'precautions are never deleted; end them instead' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- The only change allowed is ending an active precaution.
  IF OLD."endedAt" IS NOT NULL
     OR NEW."endedAt" IS NULL
     OR (to_jsonb(NEW) - 'endedAt' - 'endedBy' - 'endReason') IS DISTINCT FROM (to_jsonb(OLD) - 'endedAt' - 'endedBy' - 'endReason') THEN
    RAISE EXCEPTION 'precaution % can only be ended', OLD."id" USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "physio_precautions_guard" BEFORE UPDATE OR DELETE ON "physio_precautions"
  FOR EACH ROW EXECUTE FUNCTION mv_physio_precaution_guard();

-- RLS: read by the hospital, the patient and an authorised clinician; write only in the actor's hospital.
DO $do$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['physio_rehab_plans', 'physio_rehab_plan_versions', 'physio_precautions'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY "tenant_isolation" ON %I
      USING (mv_bypass() OR "hospitalId" = mv_ctx('hospital_id')
             OR "patientId" = mv_ctx('patient_id') OR "patientId" = mv_ctx('authorized_patient_id'))
      WITH CHECK (mv_bypass() OR "hospitalId" = mv_ctx('hospital_id'))$p$, t);
    EXECUTE format('CREATE POLICY "definer_read" ON %I FOR SELECT TO mv_definer USING (true)', t);
  END LOOP;
END $do$;
ALTER TABLE "physio_exercises" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "physio_exercises" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "physio_exercises"
  USING (mv_bypass() OR "hospitalId" = mv_ctx('hospital_id'))
  WITH CHECK (mv_bypass() OR "hospitalId" = mv_ctx('hospital_id'));
GRANT SELECT, INSERT, UPDATE ON "physio_rehab_plans", "physio_rehab_plan_versions", "physio_exercises", "physio_precautions" TO mv_app;
GRANT SELECT ("id", "hospitalId", "patientId") ON "physio_rehab_plans" TO mv_definer;

-- Resource resolution for rehabilitation plans (the rest unchanged from 20261011000001).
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
    ELSE RAISE EXCEPTION 'mv_resolve: unknown kind %', kind;
  END CASE;
END $$;
