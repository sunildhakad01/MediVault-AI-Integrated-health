-- Phase 2 · indexes (B-33, Audit §7.1) and race-proof uniqueness (B-30, B-31, B-04).
-- Partial unique indexes are the database-level guarantee the Phase 5 services rely on:
--   - one active appointment per doctor per start instant
--   - one open admission per bed, and per patient
--   - one captured payment per invoice
--
-- rollback: DROP INDEX for each index below; DROP TABLE "bed_admissions", "invoice_payments";
--   DROP TYPE "PaymentMethod", "PaymentStatus".

-- Foreign-key and hot-query indexes -------------------------------------------------
CREATE INDEX "appointments_doctorId_startsAt_idx" ON "appointments"("doctorId", "startsAt");
CREATE INDEX "appointments_patientId_startsAt_idx" ON "appointments"("patientId", "startsAt");
CREATE INDEX "appointments_hospitalId_status_startsAt_idx" ON "appointments"("hospitalId", "status", "startsAt");
CREATE INDEX "prescriptions_patientId_idx" ON "prescriptions"("patientId");
CREATE INDEX "prescriptions_doctorId_idx" ON "prescriptions"("doctorId");
CREATE INDEX "prescriptions_hospitalId_idx" ON "prescriptions"("hospitalId");
CREATE INDEX "lab_orders_patientId_idx" ON "lab_orders"("patientId");
CREATE INDEX "lab_orders_doctorId_idx" ON "lab_orders"("doctorId");
CREATE INDEX "lab_orders_hospitalId_status_idx" ON "lab_orders"("hospitalId", "status");
CREATE INDEX "lab_reports_labOrderId_idx" ON "lab_reports"("labOrderId");
CREATE INDEX "lab_reports_patientId_idx" ON "lab_reports"("patientId");
CREATE INDEX "lab_reports_hospitalId_idx" ON "lab_reports"("hospitalId");
CREATE INDEX "consultation_notes_patientId_idx" ON "consultation_notes"("patientId");
CREATE INDEX "consultation_notes_doctorId_idx" ON "consultation_notes"("doctorId");
CREATE INDEX "consultation_notes_hospitalId_idx" ON "consultation_notes"("hospitalId");
CREATE INDEX "invoices_patientId_idx" ON "invoices"("patientId");
CREATE INDEX "invoices_doctorId_idx" ON "invoices"("doctorId");
CREATE INDEX "invoices_hospitalId_status_paidAt_idx" ON "invoices"("hospitalId", "status", "paidAt");
CREATE INDEX "notifications_userId_read_createdAt_idx" ON "notifications"("userId", "read", "createdAt");
CREATE INDEX "otp_logs_identifier_type_expiresAt_idx" ON "otp_logs"("identifier", "type", "expiresAt");
CREATE INDEX "otp_logs_userId_idx" ON "otp_logs"("userId");
CREATE INDEX "login_history_userId_createdAt_idx" ON "login_history"("userId", "createdAt");
CREATE INDEX "doctors_hospitalId_status_specialization_clinicCity_idx" ON "doctors"("hospitalId", "status", "specialization", "clinicCity");
CREATE INDEX "patients_phone_idx" ON "patients"("phone");
CREATE INDEX "patients_email_idx" ON "patients"("email");
CREATE INDEX "beds_hospitalId_status_idx" ON "beds"("hospitalId", "status");
CREATE INDEX "beds_patientId_idx" ON "beds"("patientId");
CREATE INDEX "wards_hospitalId_idx" ON "wards"("hospitalId");
CREATE INDEX "doctor_invites_hospitalId_idx" ON "doctor_invites"("hospitalId");
CREATE INDEX "hospital_staff_hospitalId_idx" ON "hospital_staff"("hospitalId");
CREATE INDEX "hospital_staff_userId_idx" ON "hospital_staff"("userId");
CREATE INDEX "medication_reminders_patientId_idx" ON "medication_reminders"("patientId");
CREATE INDEX "medication_reminders_prescriptionId_idx" ON "medication_reminders"("prescriptionId");
CREATE INDEX "ratings_patientId_idx" ON "ratings"("patientId");
CREATE INDEX "ratings_hospitalId_idx" ON "ratings"("hospitalId");
CREATE INDEX "insurance_claims_patientId_idx" ON "insurance_claims"("patientId");
CREATE INDEX "admin_audit_logs_adminId_idx" ON "admin_audit_logs"("adminId");
CREATE INDEX "admin_audit_logs_createdAt_idx" ON "admin_audit_logs"("createdAt");

-- One active appointment per doctor per start instant (B-30) ---------------------------
-- Duplicates already present are logged and the later ones cancelled before the index is built.
WITH ranked AS (
  SELECT "id", row_number() OVER (PARTITION BY "doctorId", "startsAt" ORDER BY "createdAt", "id") AS n
    FROM "appointments"
   WHERE "status" IN ('scheduled', 'confirmed', 'walk_in') AND "deletedAt" IS NULL
), dupes AS (SELECT "id" FROM ranked WHERE n > 1)
INSERT INTO "data_quality_issues" ("migration","tableName","rowId","columnName","issue")
SELECT '20261002000009_indexes', 'appointments', "id", 'startsAt', 'double-booked slot; later booking cancelled' FROM dupes;
UPDATE "appointments" SET "status" = 'cancelled', "cancelledBy" = 'system:migration', "cancellationReason" = 'Double-booked slot detected during data migration'
 WHERE "id" IN (SELECT "rowId" FROM "data_quality_issues" WHERE "migration" = '20261002000009_indexes');
CREATE UNIQUE INDEX "appointments_active_slot_key" ON "appointments"("doctorId", "startsAt")
  WHERE "status" IN ('scheduled', 'confirmed', 'walk_in') AND "deletedAt" IS NULL;

-- Bed admissions history (B-31) ----------------------------------------------------------
CREATE TABLE "bed_admissions" (
    "id" UUID NOT NULL DEFAULT mv_uuidv7(),
    "hospitalId" TEXT NOT NULL,
    "bedId" TEXT NOT NULL,
    "patientId" TEXT NOT NULL,
    "admittingDoctorId" TEXT,
    "admittedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "admittedBy" TEXT NOT NULL,
    "dischargedAt" TIMESTAMPTZ(3),
    "dischargedBy" TEXT,
    "dischargeNotes" VARCHAR(4000),
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "bed_admissions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "bed_admissions_discharge_chk" CHECK ("dischargedAt" IS NULL OR "dischargedAt" >= "admittedAt")
);
ALTER TABLE "bed_admissions" ADD CONSTRAINT "bed_admissions_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "bed_admissions" ADD CONSTRAINT "bed_admissions_bedId_fkey" FOREIGN KEY ("bedId") REFERENCES "beds"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "bed_admissions" ADD CONSTRAINT "bed_admissions_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "bed_admissions" ADD CONSTRAINT "bed_admissions_admittingDoctorId_fkey" FOREIGN KEY ("admittingDoctorId") REFERENCES "doctors"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "bed_admissions_hospitalId_admittedAt_idx" ON "bed_admissions"("hospitalId", "admittedAt");
CREATE INDEX "bed_admissions_patientId_idx" ON "bed_admissions"("patientId");
CREATE INDEX "bed_admissions_admittingDoctorId_idx" ON "bed_admissions"("admittingDoctorId");
CREATE UNIQUE INDEX "bed_admissions_open_bed_key" ON "bed_admissions"("bedId") WHERE "dischargedAt" IS NULL;
CREATE UNIQUE INDEX "bed_admissions_open_patient_key" ON "bed_admissions"("patientId") WHERE "dischargedAt" IS NULL;

-- Current occupants become open admissions.
INSERT INTO "bed_admissions" ("hospitalId","bedId","patientId","admittingDoctorId","admittedAt","admittedBy","updatedAt")
SELECT b."hospitalId", b."id", b."patientId", d."id", COALESCE(b."admittedAt", b."updatedAt"), 'system:migration', CURRENT_TIMESTAMP
  FROM "beds" b LEFT JOIN "doctors" d ON d."id" = b."admittingDoctorId"
 WHERE b."status" = 'occupied' AND b."patientId" IS NOT NULL;

-- Payments (B-04) ---------------------------------------------------------------------------
CREATE TYPE "PaymentMethod" AS ENUM ('cash', 'upi', 'card', 'netbanking', 'razorpay', 'insurance');
CREATE TYPE "PaymentStatus" AS ENUM ('created', 'captured', 'failed', 'refunded');
CREATE TABLE "invoice_payments" (
    "id" UUID NOT NULL DEFAULT mv_uuidv7(),
    "invoiceId" TEXT NOT NULL,
    "hospitalId" TEXT NOT NULL,
    "amountPaise" INTEGER NOT NULL,
    "method" "PaymentMethod" NOT NULL,
    "status" "PaymentStatus" NOT NULL DEFAULT 'created',
    "reference" VARCHAR(100),
    "gatewayOrderId" VARCHAR(100),
    "gatewayPaymentId" VARCHAR(100),
    "recordedBy" TEXT NOT NULL,
    "capturedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "invoice_payments_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "invoice_payments_amount_chk" CHECK ("amountPaise" > 0),
    CONSTRAINT "invoice_payments_captured_chk" CHECK ("status" <> 'captured' OR "capturedAt" IS NOT NULL),
    CONSTRAINT "invoice_payments_reference_chk" CHECK ("method" NOT IN ('upi', 'card', 'netbanking') OR "reference" IS NOT NULL)
);
ALTER TABLE "invoice_payments" ADD CONSTRAINT "invoice_payments_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "invoice_payments" ADD CONSTRAINT "invoice_payments_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "invoice_payments_invoiceId_idx" ON "invoice_payments"("invoiceId");
CREATE INDEX "invoice_payments_hospitalId_createdAt_idx" ON "invoice_payments"("hospitalId", "createdAt");
CREATE UNIQUE INDEX "invoice_payments_gatewayPaymentId_key" ON "invoice_payments"("gatewayPaymentId");
CREATE UNIQUE INDEX "invoice_payments_captured_key" ON "invoice_payments"("invoiceId") WHERE "status" = 'captured';
