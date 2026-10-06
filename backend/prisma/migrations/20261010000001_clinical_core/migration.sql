-- Phase 9.2 (brief §7.0): the clinical platform core.
--   encounters                    working encounter (draft JSON while unsigned)
--   clinical_record_versions      + "sealed": a signed version and everything tied to it is immutable
--   encounter_sections            narrative sections of a signed version (schema-versioned JSON)
--   diagnoses                     coded diagnoses of a signed version (ICD-10 and/or SNOMED, or an uncoded reason)
--   clinical_observations         vitals / measurements (LOINC or local code, UCUM unit, provenance)
--   patient_allergies, allergy_reviews   allergy entries and the review that sets patients.allergyStatus
--   external_medications          medicines prescribed elsewhere, reconciled by a clinician
--   prescription_items, prescription_overrides   structured Rx items; persisted safety-gate overrides
--   follow_ups                    planned follow-up per encounter
-- Clinical rows are never deleted (no DELETE grant; Restrict foreign keys).
-- rollback: DROP the tables above (export first), DROP COLUMN prescriptions.encounterId/status/issuedAt/
--   registrationSnapshot, clinical_record_versions.sealed; recreate trigger clinical_record_versions_immutable
--   (20261002000011); restore mv_resolve from 20261007000001.

CREATE TYPE "Workspace" AS ENUM ('NUTRITION', 'DERMATOLOGY', 'DENTISTRY', 'PSYCHOLOGY', 'PHYSIOTHERAPY', 'GENERAL');
CREATE TYPE "EncounterType" AS ENUM ('NEW', 'FOLLOW_UP', 'PROCEDURE', 'TELE');
CREATE TYPE "EncounterStatus" AS ENUM ('DRAFT', 'IN_PROGRESS', 'READY_TO_SIGN', 'SIGNED');
CREATE TYPE "DiagnosisRank" AS ENUM ('PRIMARY', 'SECONDARY', 'DIFFERENTIAL');
CREATE TYPE "DiagnosisCertainty" AS ENUM ('CONFIRMED', 'PROVISIONAL');
CREATE TYPE "Provenance" AS ENUM ('P1_INHERITED', 'P2_COMPUTED', 'P3_DEVICE', 'P4_PATIENT_REPORTED', 'P5_SELECTED', 'P6_AUTHORED');
CREATE TYPE "AllergySeverity" AS ENUM ('MILD', 'MODERATE', 'SEVERE', 'UNKNOWN');
CREATE TYPE "AllergyCertainty" AS ENUM ('CONFIRMED', 'SUSPECTED');
CREATE TYPE "AllergyReviewOutcome" AS ENUM ('NO_KNOWN_ALLERGIES', 'KNOWN_ALLERGIES', 'CONFIRMED_UNCHANGED');
CREATE TYPE "PrescriptionStatus" AS ENUM ('DRAFT', 'ISSUED', 'CANCELLED');
CREATE TYPE "SafetyGate" AS ENUM ('ALLERGY', 'INTERACTION', 'DUPLICATE', 'DOSE', 'POPULATION');
CREATE TYPE "FollowUpStatus" AS ENUM ('PLANNED', 'BOOKED', 'DONE', 'MISSED', 'CANCELLED');

-- ── encounters ───────────────────────────────────────────────────────────────
CREATE TABLE "encounters" (
  "id" UUID NOT NULL DEFAULT mv_uuidv7(),
  "hospitalId" TEXT NOT NULL,
  "patientId" TEXT NOT NULL,
  "clinicianId" TEXT NOT NULL,
  "appointmentId" TEXT,
  "workspace" "Workspace" NOT NULL,
  "type" "EncounterType" NOT NULL,
  "status" "EncounterStatus" NOT NULL DEFAULT 'DRAFT',
  "formDefinitionId" VARCHAR(60) NOT NULL,
  "formDefinitionVersion" INTEGER NOT NULL,
  "draft" JSONB NOT NULL DEFAULT '{}',
  "recordId" UUID,
  "signedVersionNo" INTEGER,
  "signedAt" TIMESTAMPTZ(3),
  "signedBy" TEXT,
  -- Carry-forward rule 4 (§7.0.6): current medications confirmed in this encounter.
  "medicationsReviewedAt" TIMESTAMPTZ(3),
  "medicationsReviewedBy" TEXT,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  CONSTRAINT "encounters_pkey" PRIMARY KEY ("id"),
  -- Signature fields are all set when SIGNED and all empty before.
  CONSTRAINT "encounters_signed_chk" CHECK (CASE WHEN "status" = 'SIGNED'
    THEN "signedAt" IS NOT NULL AND "signedBy" IS NOT NULL AND "recordId" IS NOT NULL AND "signedVersionNo" IS NOT NULL
    ELSE "signedAt" IS NULL AND "signedBy" IS NULL AND "recordId" IS NULL AND "signedVersionNo" IS NULL END)
);
CREATE UNIQUE INDEX "encounters_appointmentId_key" ON "encounters"("appointmentId");
CREATE UNIQUE INDEX "encounters_recordId_key" ON "encounters"("recordId");
CREATE INDEX "encounters_patientId_createdAt_idx" ON "encounters"("patientId", "createdAt");
CREATE INDEX "encounters_clinicianId_status_idx" ON "encounters"("clinicianId", "status");
CREATE INDEX "encounters_hospitalId_idx" ON "encounters"("hospitalId");
ALTER TABLE "encounters" ADD CONSTRAINT "encounters_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "encounters" ADD CONSTRAINT "encounters_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "encounters" ADD CONSTRAINT "encounters_clinicianId_fkey" FOREIGN KEY ("clinicianId") REFERENCES "doctors"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "encounters" ADD CONSTRAINT "encounters_appointmentId_fkey" FOREIGN KEY ("appointmentId") REFERENCES "appointments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "encounters" ADD CONSTRAINT "encounters_recordId_fkey" FOREIGN KEY ("recordId") REFERENCES "clinical_records"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ── sealed signed versions ───────────────────────────────────────────────────
-- A version is written unsealed inside the signing transaction, its content rows are added,
-- then it is sealed. From then on nothing tied to it can be inserted, changed or deleted.
ALTER TABLE "clinical_record_versions" ADD COLUMN "sealed" BOOLEAN NOT NULL DEFAULT TRUE;

CREATE OR REPLACE FUNCTION mv_record_version_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'clinical record versions are never deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD."sealed" THEN
    RAISE EXCEPTION 'signed clinical record version % is immutable', OLD."id" USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Unsealed: the only permitted change is sealing it.
  IF NEW."sealed" IS DISTINCT FROM TRUE OR (to_jsonb(NEW) - 'sealed') IS DISTINCT FROM (to_jsonb(OLD) - 'sealed') THEN
    RAISE EXCEPTION 'an unsealed version can only be sealed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
-- Replaces "clinical_record_versions_immutable" (20261002000011), which refused every update
-- and so could not allow the one permitted change, sealing. The TRUNCATE guard stays.
DROP TRIGGER "clinical_record_versions_immutable" ON "clinical_record_versions";
CREATE TRIGGER "clinical_record_versions_guard" BEFORE UPDATE OR DELETE ON "clinical_record_versions"
  FOR EACH ROW EXECUTE FUNCTION mv_record_version_guard();

CREATE OR REPLACE FUNCTION mv_version_content_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v uuid; s boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '% rows are never deleted', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION '% rows of a signed version are immutable', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
  END IF;
  v := NEW."recordVersionId";
  IF v IS NOT NULL THEN
    SELECT "sealed" INTO s FROM clinical_record_versions WHERE "id" = v;
    IF s THEN
      RAISE EXCEPTION 'version % is signed: content cannot be added', v USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- ── narrative sections of a signed version ───────────────────────────────────
CREATE TABLE "encounter_sections" (
  "id" UUID NOT NULL DEFAULT mv_uuidv7(),
  "recordVersionId" UUID NOT NULL,
  "encounterId" UUID NOT NULL,
  "hospitalId" TEXT NOT NULL,
  "patientId" TEXT NOT NULL,
  "sectionKey" VARCHAR(60) NOT NULL,
  "schemaVersion" INTEGER NOT NULL,
  "content" JSONB NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "encounter_sections_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "encounter_sections_recordVersionId_sectionKey_key" ON "encounter_sections"("recordVersionId", "sectionKey");
CREATE INDEX "encounter_sections_encounterId_idx" ON "encounter_sections"("encounterId");
CREATE INDEX "encounter_sections_patientId_idx" ON "encounter_sections"("patientId");

-- ── diagnoses ────────────────────────────────────────────────────────────────
CREATE TABLE "diagnoses" (
  "id" UUID NOT NULL DEFAULT mv_uuidv7(),
  "recordVersionId" UUID NOT NULL,
  "encounterId" UUID NOT NULL,
  "hospitalId" TEXT NOT NULL,
  "patientId" TEXT NOT NULL,
  "rank" "DiagnosisRank" NOT NULL,
  "position" INTEGER NOT NULL DEFAULT 0,
  "certainty" "DiagnosisCertainty" NOT NULL DEFAULT 'CONFIRMED',
  "icd10Code" VARCHAR(10),
  "snomedCode" VARCHAR(20),
  "display" VARCHAR(300) NOT NULL,
  "freeText" VARCHAR(500),
  "uncodedReason" VARCHAR(300),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "diagnoses_pkey" PRIMARY KEY ("id"),
  -- §7.0.12: free text only as an adjunct to a code, or with a stated reason.
  CONSTRAINT "diagnoses_coded_chk" CHECK ("icd10Code" IS NOT NULL OR "snomedCode" IS NOT NULL OR "uncodedReason" IS NOT NULL)
);
CREATE INDEX "diagnoses_patientId_idx" ON "diagnoses"("patientId");
CREATE INDEX "diagnoses_encounterId_idx" ON "diagnoses"("encounterId");
CREATE INDEX "diagnoses_icd10Code_idx" ON "diagnoses"("icd10Code");
CREATE INDEX "diagnoses_recordVersionId_idx" ON "diagnoses"("recordVersionId");

-- ── observations ─────────────────────────────────────────────────────────────
CREATE TABLE "clinical_observations" (
  "id" UUID NOT NULL DEFAULT mv_uuidv7(),
  "hospitalId" TEXT NOT NULL,
  "patientId" TEXT NOT NULL,
  "encounterId" UUID,
  "recordVersionId" UUID,
  "codeSystem" VARCHAR(10) NOT NULL,
  "code" VARCHAR(40) NOT NULL,
  "display" VARCHAR(200) NOT NULL,
  "valueNumeric" DECIMAL(14,4),
  "valueText" VARCHAR(500),
  "unit" VARCHAR(40),
  "effectiveAt" TIMESTAMPTZ(3) NOT NULL,
  "provenance" "Provenance" NOT NULL,
  "enteredBy" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "clinical_observations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "clinical_observations_value_chk" CHECK ("valueNumeric" IS NOT NULL OR "valueText" IS NOT NULL),
  CONSTRAINT "clinical_observations_system_chk" CHECK ("codeSystem" IN ('LOINC', 'SNOMED', 'LOCAL'))
);
CREATE INDEX "clinical_observations_patientId_code_effectiveAt_idx" ON "clinical_observations"("patientId", "code", "effectiveAt");
CREATE INDEX "clinical_observations_encounterId_idx" ON "clinical_observations"("encounterId");
CREATE INDEX "clinical_observations_recordVersionId_idx" ON "clinical_observations"("recordVersionId");

-- ── allergies ────────────────────────────────────────────────────────────────
CREATE TABLE "patient_allergies" (
  "id" UUID NOT NULL DEFAULT mv_uuidv7(),
  "patientId" TEXT NOT NULL,
  "hospitalId" TEXT NOT NULL,
  "substanceSystem" VARCHAR(10),
  "substanceCode" VARCHAR(40),
  "substanceText" VARCHAR(200) NOT NULL,
  "reaction" VARCHAR(500),
  "severity" "AllergySeverity" NOT NULL DEFAULT 'UNKNOWN',
  "certainty" "AllergyCertainty" NOT NULL DEFAULT 'CONFIRMED',
  "active" BOOLEAN NOT NULL DEFAULT TRUE,
  "recordedBy" TEXT NOT NULL,
  "recordedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "inactivatedBy" TEXT,
  "inactivatedAt" TIMESTAMPTZ(3),
  "inactivatedReason" VARCHAR(300),
  "version" INTEGER NOT NULL DEFAULT 1,
  CONSTRAINT "patient_allergies_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "patient_allergies_inactive_chk" CHECK ("active" OR ("inactivatedBy" IS NOT NULL AND "inactivatedAt" IS NOT NULL AND "inactivatedReason" IS NOT NULL))
);
CREATE INDEX "patient_allergies_patientId_active_idx" ON "patient_allergies"("patientId", "active");

CREATE TABLE "allergy_reviews" (
  "id" UUID NOT NULL DEFAULT mv_uuidv7(),
  "patientId" TEXT NOT NULL,
  "hospitalId" TEXT NOT NULL,
  "encounterId" UUID,
  "outcome" "AllergyReviewOutcome" NOT NULL,
  "reviewedBy" TEXT NOT NULL,
  "reviewedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "allergy_reviews_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "allergy_reviews_patientId_reviewedAt_idx" ON "allergy_reviews"("patientId", "reviewedAt");

-- ── external medications (reconciled) ────────────────────────────────────────
CREATE TABLE "external_medications" (
  "id" UUID NOT NULL DEFAULT mv_uuidv7(),
  "patientId" TEXT NOT NULL,
  "hospitalId" TEXT NOT NULL,
  "drugText" VARCHAR(200) NOT NULL,
  "ingredientCodes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "dose" VARCHAR(100),
  "startedOn" DATE,
  "prescriber" VARCHAR(200),
  "active" BOOLEAN NOT NULL DEFAULT TRUE,
  "reconciledBy" TEXT NOT NULL,
  "reconciledAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "stoppedBy" TEXT,
  "stoppedAt" TIMESTAMPTZ(3),
  "version" INTEGER NOT NULL DEFAULT 1,
  CONSTRAINT "external_medications_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "external_medications_patientId_active_idx" ON "external_medications"("patientId", "active");

-- ── prescriptions: structured items and persisted overrides ──────────────────
ALTER TABLE "prescriptions"
  ADD COLUMN "encounterId" UUID,
  ADD COLUMN "status" "PrescriptionStatus" NOT NULL DEFAULT 'ISSUED',
  ADD COLUMN "issuedAt" TIMESTAMPTZ(3),
  ADD COLUMN "registrationSnapshot" JSONB;
UPDATE "prescriptions" SET "issuedAt" = "createdAt" WHERE "issuedAt" IS NULL;
CREATE INDEX "prescriptions_encounterId_idx" ON "prescriptions"("encounterId");
ALTER TABLE "prescriptions" ADD CONSTRAINT "prescriptions_encounterId_fkey" FOREIGN KEY ("encounterId") REFERENCES "encounters"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "prescription_items" (
  "id" UUID NOT NULL DEFAULT mv_uuidv7(),
  "prescriptionId" TEXT NOT NULL,
  "position" INTEGER NOT NULL,
  "drugText" VARCHAR(200) NOT NULL,
  "ingredientCodes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "strength" VARCHAR(60),
  "form" VARCHAR(40),
  "route" VARCHAR(40),
  "dose" DECIMAL(12,4),
  "doseUnit" VARCHAR(20),
  "timesPerDay" INTEGER,
  "intervalHours" DECIMAL(6,2),
  "timing" VARCHAR(60),
  "durationDays" INTEGER,
  "quantity" VARCHAR(40),
  "prn" BOOLEAN NOT NULL DEFAULT FALSE,
  "instructions" VARCHAR(500),
  "indication" VARCHAR(200),
  CONSTRAINT "prescription_items_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "prescription_items_frequency_chk" CHECK ("timesPerDay" IS NULL OR "timesPerDay" BETWEEN 1 AND 24),
  CONSTRAINT "prescription_items_duration_chk" CHECK ("durationDays" IS NULL OR "durationDays" BETWEEN 1 AND 3650)
);
CREATE UNIQUE INDEX "prescription_items_prescriptionId_position_key" ON "prescription_items"("prescriptionId", "position");
ALTER TABLE "prescription_items" ADD CONSTRAINT "prescription_items_prescriptionId_fkey" FOREIGN KEY ("prescriptionId") REFERENCES "prescriptions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "prescription_overrides" (
  "id" UUID NOT NULL DEFAULT mv_uuidv7(),
  "prescriptionId" TEXT NOT NULL,
  "gate" "SafetyGate" NOT NULL,
  "rule" VARCHAR(100) NOT NULL,
  "severity" VARCHAR(20) NOT NULL,
  "message" VARCHAR(500) NOT NULL,
  "reason" VARCHAR(1000) NOT NULL,
  "actorUserId" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "prescription_overrides_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "prescription_overrides_reason_chk" CHECK (char_length(btrim("reason")) >= 15)
);
CREATE INDEX "prescription_overrides_prescriptionId_idx" ON "prescription_overrides"("prescriptionId");
CREATE INDEX "prescription_overrides_gate_rule_idx" ON "prescription_overrides"("gate", "rule");
ALTER TABLE "prescription_overrides" ADD CONSTRAINT "prescription_overrides_prescriptionId_fkey" FOREIGN KEY ("prescriptionId") REFERENCES "prescriptions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ── follow-ups ───────────────────────────────────────────────────────────────
CREATE TABLE "follow_ups" (
  "id" UUID NOT NULL DEFAULT mv_uuidv7(),
  "hospitalId" TEXT NOT NULL,
  "patientId" TEXT NOT NULL,
  "encounterId" UUID NOT NULL,
  "workspace" "Workspace" NOT NULL,
  "dueDate" DATE NOT NULL,
  "purpose" VARCHAR(300) NOT NULL,
  "plannedAssessments" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "status" "FollowUpStatus" NOT NULL DEFAULT 'PLANNED',
  "appointmentId" TEXT,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  CONSTRAINT "follow_ups_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "follow_ups_patientId_dueDate_idx" ON "follow_ups"("patientId", "dueDate");
CREATE INDEX "follow_ups_hospitalId_status_dueDate_idx" ON "follow_ups"("hospitalId", "status", "dueDate");

-- Foreign keys for the patient/hospital/encounter/version columns above.
DO $do$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['encounter_sections', 'diagnoses', 'clinical_observations', 'patient_allergies', 'allergy_reviews', 'external_medications', 'follow_ups'] LOOP
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE', t, t || '_patientId_fkey');
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE', t, t || '_hospitalId_fkey');
  END LOOP;
  FOREACH t IN ARRAY ARRAY['encounter_sections', 'diagnoses', 'clinical_observations', 'allergy_reviews', 'follow_ups'] LOOP
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY ("encounterId") REFERENCES "encounters"("id") ON DELETE RESTRICT ON UPDATE CASCADE', t, t || '_encounterId_fkey');
  END LOOP;
  FOREACH t IN ARRAY ARRAY['encounter_sections', 'diagnoses', 'clinical_observations'] LOOP
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY ("recordVersionId") REFERENCES "clinical_record_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE', t, t || '_recordVersionId_fkey');
    EXECUTE format('CREATE TRIGGER %I BEFORE INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION mv_version_content_guard()', t || '_version_guard', t);
  END LOOP;
END $do$;

-- Append-only history.
CREATE OR REPLACE FUNCTION mv_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
END $$;
CREATE TRIGGER "allergy_reviews_append_only" BEFORE UPDATE OR DELETE ON "allergy_reviews" FOR EACH ROW EXECUTE FUNCTION mv_append_only();
CREATE TRIGGER "prescription_overrides_append_only" BEFORE UPDATE OR DELETE ON "prescription_overrides" FOR EACH ROW EXECUTE FUNCTION mv_append_only();

-- ── RLS: tenant / patient isolation, as for clinical files ───────────────────
DO $do$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['encounters', 'encounter_sections', 'diagnoses', 'clinical_observations', 'patient_allergies', 'allergy_reviews', 'external_medications', 'follow_ups'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY "tenant_isolation" ON %I
      USING (mv_bypass() OR "hospitalId" = mv_ctx('hospital_id')
             OR "patientId" = mv_ctx('patient_id') OR "patientId" = mv_ctx('authorized_patient_id'))
      WITH CHECK (mv_bypass() OR "hospitalId" = mv_ctx('hospital_id')
             OR "patientId" = mv_ctx('patient_id') OR "patientId" = mv_ctx('authorized_patient_id'))$p$, t);
    EXECUTE format('CREATE POLICY "definer_read" ON %I FOR SELECT TO mv_definer USING (true)', t);
  END LOOP;
END $do$;
-- prescription_items / prescription_overrides follow their prescription (no own tenant column).
GRANT SELECT, INSERT, UPDATE ON "encounters", "patient_allergies", "external_medications", "follow_ups" TO mv_app;
GRANT SELECT, INSERT ON "encounter_sections", "diagnoses", "clinical_observations", "allergy_reviews", "prescription_items", "prescription_overrides" TO mv_app;
-- Default privileges would also grant UPDATE: these rows are insert-only.
REVOKE UPDATE ON "encounter_sections", "diagnoses", "clinical_observations", "allergy_reviews", "prescription_items", "prescription_overrides" FROM mv_app;

-- Items and overrides have no tenant column: they are visible exactly when their
-- prescription is (the subquery runs under the prescriptions table's own RLS).
DO $do$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['prescription_items', 'prescription_overrides'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY "via_prescription" ON %I
      USING (mv_bypass() OR EXISTS (SELECT 1 FROM prescriptions p WHERE p."id" = "prescriptionId"))
      WITH CHECK (mv_bypass() OR EXISTS (SELECT 1 FROM prescriptions p WHERE p."id" = "prescriptionId"))$p$, t);
  END LOOP;
END $do$;
GRANT SELECT ("id", "hospitalId", "patientId", "clinicianId", "status") ON "encounters" TO mv_definer;
GRANT SELECT ("id", "hospitalId", "patientId", "status") ON "follow_ups" TO mv_definer;
GRANT SELECT ("id", "hospitalId", "patientId", "active") ON "patient_allergies" TO mv_definer;

-- ── resource resolution for the new kinds ────────────────────────────────────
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
    ELSE RAISE EXCEPTION 'mv_resolve: unknown kind %', kind;
  END CASE;
END $$;
