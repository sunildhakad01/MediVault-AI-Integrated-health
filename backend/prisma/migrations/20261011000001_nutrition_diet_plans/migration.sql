-- Phase 10a: Nutrition diet plans (brief §7.1 "Diet Plan Builder", "Safety"; §7.7 patient-reported data).
-- A plan is patient-level per hospital with a pointer to its current published version. A
-- published version is immutable: the only change allowed is PUBLISHED → SUPERSEDED when the
-- next version is published, and versions are never deleted. Publishing any version after
-- the first needs a reason. Templates are clinicians' own saved plans (none are seeded).
-- Patients may add their own weight/adherence entries as patient-reported observations.
-- rollback: DROP TABLE "nutrition_plan_templates", "nutrition_diet_plan_versions", "nutrition_diet_plans";
--           DROP TYPE "DietPlanStatus"; DROP POLICY "patient_reported_insert" ON "clinical_observations";
--           (and restore mv_resolve from 20261010000001)

CREATE TYPE "DietPlanStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'SUPERSEDED');

CREATE TABLE "nutrition_diet_plans" (
  "id" UUID NOT NULL DEFAULT mv_uuidv7(),
  "hospitalId" TEXT NOT NULL,
  "patientId" TEXT NOT NULL,
  "currentVersionId" UUID,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  CONSTRAINT "nutrition_diet_plans_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "nutrition_diet_plans_hospitalId_patientId_key" ON "nutrition_diet_plans"("hospitalId", "patientId");
CREATE INDEX "nutrition_diet_plans_patientId_idx" ON "nutrition_diet_plans"("patientId");
ALTER TABLE "nutrition_diet_plans" ADD CONSTRAINT "nutrition_diet_plans_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "nutrition_diet_plans" ADD CONSTRAINT "nutrition_diet_plans_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "nutrition_diet_plan_versions" (
  "id" UUID NOT NULL DEFAULT mv_uuidv7(),
  "planId" UUID NOT NULL,
  "hospitalId" TEXT NOT NULL,
  "patientId" TEXT NOT NULL,
  "versionNo" INTEGER NOT NULL,
  "status" "DietPlanStatus" NOT NULL DEFAULT 'DRAFT',
  "encounterId" UUID,
  "authorDoctorId" TEXT NOT NULL,
  "authorUserId" TEXT NOT NULL,
  "previousVersionId" UUID,
  "reasonForChange" VARCHAR(1000),
  "content" JSONB NOT NULL,
  -- What the safety guards saw at publication (TDEE basis, findings, eating-concern decision).
  "safety" JSONB,
  "contentHash" CHAR(64),
  "publishedAt" TIMESTAMPTZ(3),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  CONSTRAINT "nutrition_diet_plan_versions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "nutrition_diet_plan_versions_versionNo_chk" CHECK ("versionNo" >= 1),
  CONSTRAINT "nutrition_diet_plan_versions_published_chk" CHECK (
    "status" = 'DRAFT' OR ("publishedAt" IS NOT NULL AND "contentHash" IS NOT NULL AND "safety" IS NOT NULL)),
  CONSTRAINT "nutrition_diet_plan_versions_reason_chk" CHECK (
    "status" = 'DRAFT' OR "versionNo" = 1 OR char_length(btrim(coalesce("reasonForChange", ''))) >= 10)
);
CREATE UNIQUE INDEX "nutrition_diet_plan_versions_planId_versionNo_key" ON "nutrition_diet_plan_versions"("planId", "versionNo");
-- At most one draft per plan.
CREATE UNIQUE INDEX "nutrition_diet_plan_versions_one_draft" ON "nutrition_diet_plan_versions"("planId") WHERE "status" = 'DRAFT';
CREATE INDEX "nutrition_diet_plan_versions_patientId_idx" ON "nutrition_diet_plan_versions"("patientId");
ALTER TABLE "nutrition_diet_plan_versions" ADD CONSTRAINT "nutrition_diet_plan_versions_planId_fkey" FOREIGN KEY ("planId") REFERENCES "nutrition_diet_plans"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "nutrition_diet_plan_versions" ADD CONSTRAINT "nutrition_diet_plan_versions_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "nutrition_diet_plan_versions" ADD CONSTRAINT "nutrition_diet_plan_versions_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "nutrition_diet_plan_versions" ADD CONSTRAINT "nutrition_diet_plan_versions_encounterId_fkey" FOREIGN KEY ("encounterId") REFERENCES "encounters"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "nutrition_diet_plan_versions" ADD CONSTRAINT "nutrition_diet_plan_versions_authorDoctorId_fkey" FOREIGN KEY ("authorDoctorId") REFERENCES "doctors"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "nutrition_diet_plan_versions" ADD CONSTRAINT "nutrition_diet_plan_versions_previousVersionId_fkey" FOREIGN KEY ("previousVersionId") REFERENCES "nutrition_diet_plan_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "nutrition_diet_plans" ADD CONSTRAINT "nutrition_diet_plans_currentVersionId_fkey" FOREIGN KEY ("currentVersionId") REFERENCES "nutrition_diet_plan_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE OR REPLACE FUNCTION mv_diet_plan_version_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'diet plan versions are never deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD."status" = 'SUPERSEDED' THEN
    RAISE EXCEPTION 'diet plan version % is superseded and immutable', OLD."id" USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD."status" = 'PUBLISHED' THEN
    IF NEW."status" IS DISTINCT FROM 'SUPERSEDED'
       OR (to_jsonb(NEW) - 'status' - 'updatedAt') IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'updatedAt') THEN
      RAISE EXCEPTION 'published diet plan version % is immutable', OLD."id" USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "nutrition_diet_plan_versions_guard" BEFORE UPDATE OR DELETE ON "nutrition_diet_plan_versions"
  FOR EACH ROW EXECUTE FUNCTION mv_diet_plan_version_guard();

CREATE TABLE "nutrition_plan_templates" (
  "id" UUID NOT NULL DEFAULT mv_uuidv7(),
  "hospitalId" TEXT NOT NULL,
  "ownerUserId" TEXT NOT NULL,
  "name" VARCHAR(120) NOT NULL,
  "content" JSONB NOT NULL,
  "archivedAt" TIMESTAMPTZ(3),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  CONSTRAINT "nutrition_plan_templates_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "nutrition_plan_templates_hospitalId_idx" ON "nutrition_plan_templates"("hospitalId");
ALTER TABLE "nutrition_plan_templates" ADD CONSTRAINT "nutrition_plan_templates_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- RLS: read by the hospital, the patient and an authorised clinician; write only in the actor's hospital.
DO $do$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['nutrition_diet_plans', 'nutrition_diet_plan_versions'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY "tenant_isolation" ON %I
      USING (mv_bypass() OR "hospitalId" = mv_ctx('hospital_id')
             OR "patientId" = mv_ctx('patient_id') OR "patientId" = mv_ctx('authorized_patient_id'))
      WITH CHECK (mv_bypass() OR "hospitalId" = mv_ctx('hospital_id'))$p$, t);
    EXECUTE format('CREATE POLICY "definer_read" ON %I FOR SELECT TO mv_definer USING (true)', t);
  END LOOP;
END $do$;
ALTER TABLE "nutrition_plan_templates" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "nutrition_plan_templates" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "nutrition_plan_templates"
  USING (mv_bypass() OR "hospitalId" = mv_ctx('hospital_id'))
  WITH CHECK (mv_bypass() OR "hospitalId" = mv_ctx('hospital_id'));
GRANT SELECT, INSERT, UPDATE ON "nutrition_diet_plans", "nutrition_diet_plan_versions", "nutrition_plan_templates" TO mv_app;
GRANT SELECT ("id", "hospitalId", "patientId") ON "nutrition_diet_plans" TO mv_definer;

-- Patients add their own weight log / adherence as patient-reported observations (§7.7, P4).
CREATE POLICY "patient_reported_insert" ON "clinical_observations" FOR INSERT
  WITH CHECK ("patientId" = mv_ctx('patient_id') AND "provenance" = 'P4_PATIENT_REPORTED'
              AND "recordVersionId" IS NULL AND "encounterId" IS NULL);

-- Resource resolution for diet plans (the rest unchanged from 20261010000001).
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
    ELSE RAISE EXCEPTION 'mv_resolve: unknown kind %', kind;
  END CASE;
END $$;
