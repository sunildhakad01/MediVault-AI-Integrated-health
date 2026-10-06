-- Phase 10d: Dermatology (brief §7.2).
-- 1. derm_lesions: a lesion keeps one id (and a label, L1, L2 …) across visits; it is resolved,
--    never deleted. derm_lesion_observations: what was seen at each visit (location with
--    laterality, morphology …); editable until the encounter is signed, then frozen.
-- 2. clinical_images gain the encounter they were taken in and, for regions that need it
--    (genital), when explicit media consent was confirmed.
-- 3. prescriptions gain a template (GENERAL | DERMATOLOGY) and the data printed with it
--    (diagnoses, patient advice, follow-up, snapshotted at issue); items gain a category
--    (topical / systemic), the application sites picked on the body map and a taper.
-- rollback: DROP TABLE "derm_lesion_observations", "derm_lesions"; DROP FUNCTION mv_derm_observation_guard(), mv_derm_lesion_guard();
--           ALTER TABLE "clinical_images" DROP COLUMN "encounterId", DROP COLUMN "mediaConsentAt";
--           ALTER TABLE "prescriptions" DROP COLUMN "template", DROP COLUMN "templateData";
--           ALTER TABLE "prescription_items" DROP COLUMN "category", DROP COLUMN "applicationSites", DROP COLUMN "taper";
--           (and restore mv_resolve from 20261014000001)

CREATE TABLE "derm_lesions" (
  "id" UUID NOT NULL DEFAULT mv_uuidv7(),
  "hospitalId" TEXT NOT NULL,
  "patientId" TEXT NOT NULL,
  "label" VARCHAR(20) NOT NULL,
  "region" VARCHAR(40) NOT NULL,
  "side" VARCHAR(10),
  "status" VARCHAR(10) NOT NULL DEFAULT 'ACTIVE',
  "firstEncounterId" UUID NOT NULL,
  "resolvedEncounterId" UUID,
  "resolvedAt" TIMESTAMPTZ(3),
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "version" INTEGER NOT NULL DEFAULT 1,
  CONSTRAINT "derm_lesions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "derm_lesions_status_chk" CHECK ("status" IN ('ACTIVE', 'RESOLVED')),
  CONSTRAINT "derm_lesions_resolved_chk" CHECK (("status" = 'RESOLVED') = ("resolvedAt" IS NOT NULL))
);
CREATE UNIQUE INDEX "derm_lesions_hospitalId_patientId_label_key" ON "derm_lesions"("hospitalId", "patientId", "label");
ALTER TABLE "derm_lesions" ADD CONSTRAINT "derm_lesions_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "derm_lesions" ADD CONSTRAINT "derm_lesions_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "derm_lesions" ADD CONSTRAINT "derm_lesions_firstEncounterId_fkey" FOREIGN KEY ("firstEncounterId") REFERENCES "encounters"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "derm_lesion_observations" (
  "id" UUID NOT NULL DEFAULT mv_uuidv7(),
  "lesionId" UUID NOT NULL,
  "encounterId" UUID NOT NULL,
  "hospitalId" TEXT NOT NULL,
  "patientId" TEXT NOT NULL,
  "view" VARCHAR(20) NOT NULL,
  "region" VARCHAR(40) NOT NULL,
  "side" VARCHAR(10),
  "x" DECIMAL(5,4) NOT NULL,
  "y" DECIMAL(5,4) NOT NULL,
  "morphology" VARCHAR(20) NOT NULL,
  "secondary" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "configuration" VARCHAR(20),
  "distribution" VARCHAR(20),
  "lengthMm" DECIMAL(7,1),
  "widthMm" DECIMAL(7,1),
  "countBand" VARCHAR(10),
  "colour" VARCHAR(20),
  "border" VARCHAR(20),
  "surface" VARCHAR(20),
  "induration" BOOLEAN,
  "warm" BOOLEAN,
  "tender" BOOLEAN,
  "notes" VARCHAR(500),
  "observedBy" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  CONSTRAINT "derm_lesion_observations_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "derm_lesion_observations_lesionId_encounterId_key" ON "derm_lesion_observations"("lesionId", "encounterId");
CREATE INDEX "derm_lesion_observations_encounterId_idx" ON "derm_lesion_observations"("encounterId");
ALTER TABLE "derm_lesion_observations" ADD CONSTRAINT "derm_lesion_observations_lesionId_fkey" FOREIGN KEY ("lesionId") REFERENCES "derm_lesions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "derm_lesion_observations" ADD CONSTRAINT "derm_lesion_observations_encounterId_fkey" FOREIGN KEY ("encounterId") REFERENCES "encounters"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "derm_lesion_observations" ADD CONSTRAINT "derm_lesion_observations_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "derm_lesion_observations" ADD CONSTRAINT "derm_lesion_observations_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- A lesion is never deleted; it keeps its identity (status and location may change).
CREATE OR REPLACE FUNCTION mv_derm_lesion_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'lesions are never deleted; resolve them instead' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW."patientId" IS DISTINCT FROM OLD."patientId" OR NEW."label" IS DISTINCT FROM OLD."label"
     OR NEW."firstEncounterId" IS DISTINCT FROM OLD."firstEncounterId" OR NEW."hospitalId" IS DISTINCT FROM OLD."hospitalId" THEN
    RAISE EXCEPTION 'lesion % keeps its identity', OLD."id" USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "derm_lesions_guard" BEFORE UPDATE OR DELETE ON "derm_lesions"
  FOR EACH ROW EXECUTE FUNCTION mv_derm_lesion_guard();

-- Observations are never deleted and freeze when their encounter is signed.
CREATE OR REPLACE FUNCTION mv_derm_observation_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'lesion observations are never deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF EXISTS (SELECT 1 FROM encounters e WHERE e."id" = OLD."encounterId" AND e."status" = 'SIGNED') THEN
    RAISE EXCEPTION 'lesion observation % belongs to a signed encounter', OLD."id" USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW."lesionId" IS DISTINCT FROM OLD."lesionId" OR NEW."encounterId" IS DISTINCT FROM OLD."encounterId" THEN
    RAISE EXCEPTION 'lesion observation % cannot move', OLD."id" USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "derm_lesion_observations_guard" BEFORE UPDATE OR DELETE ON "derm_lesion_observations"
  FOR EACH ROW EXECUTE FUNCTION mv_derm_observation_guard();

DO $do$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['derm_lesions', 'derm_lesion_observations'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY "tenant_isolation" ON %I
      USING (mv_bypass() OR "hospitalId" = mv_ctx('hospital_id')
             OR "patientId" = mv_ctx('patient_id') OR "patientId" = mv_ctx('authorized_patient_id'))
      WITH CHECK (mv_bypass() OR "hospitalId" = mv_ctx('hospital_id'))$p$, t);
    EXECUTE format('CREATE POLICY "definer_read" ON %I FOR SELECT TO mv_definer USING (true)', t);
  END LOOP;
END $do$;
GRANT SELECT, INSERT, UPDATE ON "derm_lesions", "derm_lesion_observations" TO mv_app;
GRANT SELECT ("id", "hospitalId", "patientId", "status") ON "derm_lesions" TO mv_definer;

ALTER TABLE "clinical_images" ADD COLUMN "encounterId" UUID;
ALTER TABLE "clinical_images" ADD COLUMN "mediaConsentAt" TIMESTAMPTZ(3);
ALTER TABLE "clinical_images" ADD CONSTRAINT "clinical_images_encounterId_fkey" FOREIGN KEY ("encounterId") REFERENCES "encounters"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "clinical_images_lesionId_idx" ON "clinical_images"("lesionId");

ALTER TABLE "prescriptions" ADD COLUMN "template" VARCHAR(20) NOT NULL DEFAULT 'GENERAL';
ALTER TABLE "prescriptions" ADD COLUMN "templateData" JSONB;
ALTER TABLE "prescriptions" ADD CONSTRAINT "prescriptions_template_chk" CHECK ("template" IN ('GENERAL', 'DERMATOLOGY'));
ALTER TABLE "prescription_items" ADD COLUMN "category" VARCHAR(10);
ALTER TABLE "prescription_items" ADD COLUMN "applicationSites" JSONB;
ALTER TABLE "prescription_items" ADD COLUMN "taper" VARCHAR(300);
ALTER TABLE "prescription_items" ADD CONSTRAINT "prescription_items_category_chk" CHECK ("category" IS NULL OR "category" IN ('TOPICAL', 'SYSTEMIC'));

-- Resource resolution for dermatology lesions (the rest unchanged from 20261014000001).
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
    WHEN 'derm_lesion' THEN RETURN QUERY SELECT r."hospitalId", r."patientId", NULL::text, r."status"::text FROM derm_lesions r WHERE r."id"::text = rid;
    ELSE RAISE EXCEPTION 'mv_resolve: unknown kind %', kind;
  END CASE;
END $$;
