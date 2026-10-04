-- Phase 6.2–6.4: encrypted clinical files (brief §3.6, §6 Phase 6).
--   file_objects        + kind (ORIGINAL | THUMBNAIL) and parentId (thumbnail → original);
--                         chunks are append-only (key rotation re-wraps only the DEK).
--   clinical_documents  PDFs and images in the patient vault, lab report files, uploads.
--   clinical_images     clinical photographs with §7.2 metadata (+ 512 px thumbnail).
--   erasure_requests    patient-initiated, decided by a hospital admin against legal
--                       retention; the outcome is recorded, nothing is deleted automatically.
-- Also: legacy_exports is owner-only (the default privileges had granted it to mv_app).
-- rollback: DROP TABLE erasure_requests, clinical_images, clinical_documents; DROP TYPE the
--   new enums; ALTER TABLE file_objects DROP COLUMN "kind", DROP COLUMN "parentId";
--   DROP TRIGGER file_chunks_immutable; restore mv_resolve from 20261004000001.

REVOKE ALL ON "legacy_exports" FROM mv_app;

-- ── file objects ─────────────────────────────────────────────────────────────
CREATE TYPE "FileKind" AS ENUM ('ORIGINAL', 'THUMBNAIL');
ALTER TABLE "file_objects"
  ADD COLUMN "kind" "FileKind" NOT NULL DEFAULT 'ORIGINAL',
  ADD COLUMN "parentId" UUID;
ALTER TABLE "file_objects" ADD CONSTRAINT "file_objects_parentId_fkey"
  FOREIGN KEY ("parentId") REFERENCES "file_objects"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "file_objects" ADD CONSTRAINT "file_objects_parent_chk"
  CHECK (("kind" = 'THUMBNAIL') = ("parentId" IS NOT NULL));
CREATE INDEX "file_objects_parentId_idx" ON "file_objects"("parentId");

CREATE OR REPLACE FUNCTION mv_file_chunks_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'file_chunks is append-only';
END $$;
CREATE TRIGGER "file_chunks_immutable" BEFORE UPDATE OR DELETE ON "file_chunks"
  FOR EACH ROW EXECUTE FUNCTION mv_file_chunks_immutable();
REVOKE UPDATE ON "file_chunks" FROM mv_app;

-- ── clinical documents ───────────────────────────────────────────────────────
CREATE TYPE "ClinicalDocumentSource" AS ENUM ('PATIENT_UPLOAD', 'CLINICIAN_UPLOAD', 'LAB_REPORT', 'GENERATED');
CREATE TABLE "clinical_documents" (
    "id" UUID NOT NULL DEFAULT mv_uuidv7(),
    "patientId" TEXT NOT NULL,
    "hospitalId" TEXT,
    "fileId" UUID NOT NULL,
    "source" "ClinicalDocumentSource" NOT NULL,
    "category" "RecordCategory" NOT NULL DEFAULT 'other',
    "title" VARCHAR(200) NOT NULL,
    "documentDate" DATE,
    "labReportId" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
    "deletedAt" TIMESTAMPTZ(3),
    "deletedBy" TEXT,
    "deleteReason" VARCHAR(500),
    "version" INTEGER NOT NULL DEFAULT 1,
    CONSTRAINT "clinical_documents_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "clinical_documents_source_chk" CHECK (("source" = 'LAB_REPORT') = ("labReportId" IS NOT NULL)),
    CONSTRAINT "clinical_documents_delete_chk" CHECK (("deletedAt" IS NULL) = ("deletedBy" IS NULL AND "deleteReason" IS NULL))
);
CREATE UNIQUE INDEX "clinical_documents_fileId_key" ON "clinical_documents"("fileId");
CREATE UNIQUE INDEX "clinical_documents_labReportId_key" ON "clinical_documents"("labReportId");
CREATE INDEX "clinical_documents_patientId_createdAt_idx" ON "clinical_documents"("patientId", "createdAt");
CREATE INDEX "clinical_documents_hospitalId_idx" ON "clinical_documents"("hospitalId");
ALTER TABLE "clinical_documents" ADD CONSTRAINT "clinical_documents_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "clinical_documents" ADD CONSTRAINT "clinical_documents_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "clinical_documents" ADD CONSTRAINT "clinical_documents_fileId_fkey" FOREIGN KEY ("fileId") REFERENCES "file_objects"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "clinical_documents" ADD CONSTRAINT "clinical_documents_labReportId_fkey" FOREIGN KEY ("labReportId") REFERENCES "lab_reports"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ── clinical images ──────────────────────────────────────────────────────────
CREATE TYPE "ClinicalImageType" AS ENUM ('OVERVIEW', 'REGIONAL', 'CLOSE_UP', 'DERMOSCOPY');
CREATE TYPE "Laterality" AS ENUM ('LEFT', 'RIGHT', 'BILATERAL', 'MIDLINE', 'NOT_APPLICABLE');
CREATE TABLE "clinical_images" (
    "id" UUID NOT NULL DEFAULT mv_uuidv7(),
    "patientId" TEXT NOT NULL,
    "hospitalId" TEXT NOT NULL,
    "appointmentId" TEXT,
    "fileId" UUID NOT NULL,
    "thumbnailFileId" UUID NOT NULL,
    "region" VARCHAR(100) NOT NULL,
    "laterality" "Laterality" NOT NULL,
    "imageType" "ClinicalImageType" NOT NULL,
    "sequence" INTEGER NOT NULL DEFAULT 1,
    "lesionId" VARCHAR(64),
    "capturedAt" TIMESTAMPTZ(3) NOT NULL,
    "photographerUserId" TEXT NOT NULL,
    "showToPatient" BOOLEAN NOT NULL DEFAULT true,
    "notes" VARCHAR(1000),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
    "deletedAt" TIMESTAMPTZ(3),
    "deletedBy" TEXT,
    "deleteReason" VARCHAR(500),
    "version" INTEGER NOT NULL DEFAULT 1,
    CONSTRAINT "clinical_images_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "clinical_images_sequence_chk" CHECK ("sequence" >= 1),
    CONSTRAINT "clinical_images_delete_chk" CHECK (("deletedAt" IS NULL) = ("deletedBy" IS NULL AND "deleteReason" IS NULL))
);
CREATE UNIQUE INDEX "clinical_images_fileId_key" ON "clinical_images"("fileId");
CREATE UNIQUE INDEX "clinical_images_thumbnailFileId_key" ON "clinical_images"("thumbnailFileId");
CREATE INDEX "clinical_images_patientId_capturedAt_idx" ON "clinical_images"("patientId", "capturedAt");
CREATE INDEX "clinical_images_hospitalId_idx" ON "clinical_images"("hospitalId");
CREATE INDEX "clinical_images_appointmentId_idx" ON "clinical_images"("appointmentId");
ALTER TABLE "clinical_images" ADD CONSTRAINT "clinical_images_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "clinical_images" ADD CONSTRAINT "clinical_images_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "clinical_images" ADD CONSTRAINT "clinical_images_appointmentId_fkey" FOREIGN KEY ("appointmentId") REFERENCES "appointments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "clinical_images" ADD CONSTRAINT "clinical_images_fileId_fkey" FOREIGN KEY ("fileId") REFERENCES "file_objects"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "clinical_images" ADD CONSTRAINT "clinical_images_thumbnailFileId_fkey" FOREIGN KEY ("thumbnailFileId") REFERENCES "file_objects"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "clinical_images" ADD CONSTRAINT "clinical_images_photographerUserId_fkey" FOREIGN KEY ("photographerUserId") REFERENCES "users"("userId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ── erasure requests ─────────────────────────────────────────────────────────
CREATE TYPE "ErasureStatus" AS ENUM ('SUBMITTED', 'ACCEPTED', 'PARTIALLY_ACCEPTED', 'REJECTED', 'WITHDRAWN');
CREATE TABLE "erasure_requests" (
    "id" UUID NOT NULL DEFAULT mv_uuidv7(),
    "patientId" TEXT NOT NULL,
    "hospitalId" TEXT NOT NULL,
    "requestedBy" TEXT NOT NULL,
    "scope" VARCHAR(2000) NOT NULL,
    "reason" VARCHAR(2000) NOT NULL,
    "status" "ErasureStatus" NOT NULL DEFAULT 'SUBMITTED',
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMPTZ(3),
    "outcome" VARCHAR(2000),
    "retentionBasis" VARCHAR(500),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
    "version" INTEGER NOT NULL DEFAULT 1,
    CONSTRAINT "erasure_requests_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "erasure_requests_decision_chk" CHECK (
      ("status" IN ('SUBMITTED', 'WITHDRAWN')) = ("decidedAt" IS NULL AND "decidedBy" IS NULL AND "outcome" IS NULL)),
    CONSTRAINT "erasure_requests_retention_chk" CHECK (
      "status" NOT IN ('REJECTED', 'PARTIALLY_ACCEPTED') OR "retentionBasis" IS NOT NULL)
);
CREATE INDEX "erasure_requests_patientId_idx" ON "erasure_requests"("patientId");
CREATE INDEX "erasure_requests_hospitalId_status_idx" ON "erasure_requests"("hospitalId", "status");
ALTER TABLE "erasure_requests" ADD CONSTRAINT "erasure_requests_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "erasure_requests" ADD CONSTRAINT "erasure_requests_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "erasure_requests" ADD CONSTRAINT "erasure_requests_requestedBy_fkey" FOREIGN KEY ("requestedBy") REFERENCES "users"("userId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ── RLS: same tenant / patient rule as file_objects ──────────────────────────
DO $do$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['clinical_documents', 'clinical_images', 'erasure_requests'] LOOP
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
GRANT SELECT, INSERT, UPDATE ON "clinical_documents", "clinical_images", "erasure_requests" TO mv_app;
GRANT SELECT ("id", "hospitalId", "patientId", "source", "deletedAt") ON "clinical_documents" TO mv_definer;
GRANT SELECT ("id", "hospitalId", "patientId", "appointmentId", "showToPatient", "deletedAt") ON "clinical_images" TO mv_definer;
GRANT SELECT ("id", "hospitalId", "patientId", "status") ON "erasure_requests" TO mv_definer;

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
    ELSE RAISE EXCEPTION 'mv_resolve: unknown kind %', kind;
  END CASE;
END $$;
