-- Phase 2 · constraints (DB-2): real enums for closed value sets, CHECK constraints
-- for ranges, VARCHAR limits for free text. Values outside a new enum are mapped
-- to the closest safe value and logged in data_quality_issues.
--
-- rollback: ALTER COLUMN ... TYPE TEXT USING col::text for each enum column, DROP TYPE;
--   DROP CONSTRAINT for each *_chk below; ALTER COLUMN ... TYPE TEXT for VARCHAR limits.

CREATE TYPE "ConsultationType" AS ENUM ('in_person', 'online');
CREATE TYPE "LabOrderStatus" AS ENUM ('ordered', 'sample_collected', 'processing', 'completed', 'report_uploaded', 'cancelled');
CREATE TYPE "LabUrgency" AS ENUM ('routine', 'urgent', 'stat');
CREATE TYPE "StaffRole" AS ENUM ('receptionist', 'nurse', 'lab_technician', 'billing_staff', 'pharmacist');
CREATE TYPE "ClaimStatus" AS ENUM ('draft', 'submitted', 'in_review', 'approved', 'partially_approved', 'rejected', 'settled');
CREATE TYPE "PharmacyCategory" AS ENUM ('medicine', 'consumable', 'equipment');
CREATE TYPE "RecordCategory" AS ENUM ('report', 'prescription', 'scan', 'insurance', 'other');
CREATE TYPE "OtpType" AS ENUM ('registration', 'admin_2fa', 'forgot_pin', 'secondary_verification');

-- Map -> log -> convert, per column.
CREATE OR REPLACE FUNCTION pg_temp.mv_to_enum(tbl text, col text, typ text, allowed text[], fallback text)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  expr text := format('lower(btrim(%I::text))', col);
BEGIN
  EXECUTE format(
    'INSERT INTO "data_quality_issues" ("migration","tableName","rowId","columnName","originalValue","issue")
     SELECT %L, %L, "id"::text, %L, %I::text, %L FROM %I WHERE %I IS NOT NULL AND NOT (%s = ANY(%L::text[]))',
    '20261002000008_constraints', tbl, col, col, 'value outside ' || typ || '; mapped to ' || fallback,
    tbl, col, expr, allowed);
  EXECUTE format('ALTER TABLE %I ALTER COLUMN %I DROP DEFAULT', tbl, col);
  EXECUTE format('ALTER TABLE %I ALTER COLUMN %I TYPE %I USING (CASE WHEN %s = ANY(%L::text[]) THEN %s ELSE %L END)::%I',
                 tbl, col, typ, expr, allowed, expr, fallback, typ);
END $$;

UPDATE "lab_orders" SET "status" = 'ordered' WHERE "status" = 'pending';
SELECT pg_temp.mv_to_enum('appointments', 'consultationType', 'ConsultationType', ARRAY['in_person','online'], 'in_person');
SELECT pg_temp.mv_to_enum('lab_orders', 'status', 'LabOrderStatus', ARRAY['ordered','sample_collected','processing','completed','report_uploaded','cancelled'], 'ordered');
SELECT pg_temp.mv_to_enum('lab_orders', 'urgency', 'LabUrgency', ARRAY['routine','urgent','stat'], 'routine');
SELECT pg_temp.mv_to_enum('hospital_staff', 'role', 'StaffRole', ARRAY['receptionist','nurse','lab_technician','billing_staff','pharmacist'], 'receptionist');
SELECT pg_temp.mv_to_enum('insurance_claims', 'status', 'ClaimStatus', ARRAY['draft','submitted','in_review','approved','partially_approved','rejected','settled'], 'draft');
SELECT pg_temp.mv_to_enum('pharmacy_items', 'category', 'PharmacyCategory', ARRAY['medicine','consumable','equipment'], 'medicine');
SELECT pg_temp.mv_to_enum('medical_records', 'category', 'RecordCategory', ARRAY['report','prescription','scan','insurance','other'], 'other');
SELECT pg_temp.mv_to_enum('otp_logs', 'type', 'OtpType', ARRAY['registration','admin_2fa','forgot_pin','secondary_verification'], 'registration');

ALTER TABLE "appointments" ALTER COLUMN "consultationType" SET DEFAULT 'in_person';
ALTER TABLE "lab_orders" ALTER COLUMN "status" SET DEFAULT 'ordered';
ALTER TABLE "lab_orders" ALTER COLUMN "status" SET NOT NULL;
UPDATE "lab_orders" SET "urgency" = 'routine' WHERE "urgency" IS NULL;
ALTER TABLE "lab_orders" ALTER COLUMN "urgency" SET DEFAULT 'routine';
ALTER TABLE "lab_orders" ALTER COLUMN "urgency" SET NOT NULL;
ALTER TABLE "insurance_claims" ALTER COLUMN "status" SET DEFAULT 'draft';
ALTER TABLE "pharmacy_items" ALTER COLUMN "category" SET DEFAULT 'medicine';
ALTER TABLE "medical_records" ALTER COLUMN "category" SET DEFAULT 'other';

-- Ranges ------------------------------------------------------------------------
ALTER TABLE "ratings" ADD CONSTRAINT "ratings_stars_chk" CHECK ("stars" BETWEEN 1 AND 5);
ALTER TABLE "doctors" ADD CONSTRAINT "doctors_consultationFeePaise_chk" CHECK ("consultationFeePaise" >= 0);
ALTER TABLE "doctors" ADD CONSTRAINT "doctors_experienceYears_chk" CHECK ("experienceYears" BETWEEN 0 AND 80);
ALTER TABLE "doctor_invites" ADD CONSTRAINT "doctor_invites_consultationFeePaise_chk"
  CHECK ("consultationFeePaise" IS NULL OR "consultationFeePaise" >= 0);
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_amounts_chk"
  CHECK ("subtotalPaise" >= 0 AND "gstAmountPaise" >= 0 AND "totalPaise" >= 0 AND "gstRateBp" BETWEEN 0 AND 10000);
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_retryCount_chk" CHECK ("retryCount" >= 0);
ALTER TABLE "insurance_claims" ADD CONSTRAINT "insurance_claims_amounts_chk"
  CHECK ("claimAmountPaise" >= 0 AND ("approvedAmountPaise" IS NULL OR "approvedAmountPaise" >= 0));
ALTER TABLE "pharmacy_items" ADD CONSTRAINT "pharmacy_items_quantities_chk"
  CHECK ("quantity" >= 0 AND "reorderLevel" >= 0 AND "unitPricePaise" >= 0);
ALTER TABLE "wards" ADD CONSTRAINT "wards_totalBeds_chk" CHECK ("totalBeds" BETWEEN 0 AND 500);
ALTER TABLE "hospitals" ADD CONSTRAINT "hospitals_numberOfBeds_chk"
  CHECK ("numberOfBeds" IS NULL OR "numberOfBeds" BETWEEN 0 AND 10000);
ALTER TABLE "hospital_departments" ADD CONSTRAINT "hospital_departments_capacity_chk"
  CHECK ("dailyCapacity" > 0 AND "defaultSlotMinutes" BETWEEN 5 AND 240);
ALTER TABLE "doctor_availability" ADD CONSTRAINT "doctor_availability_window_chk"
  CHECK ("dayOfWeek" BETWEEN 0 AND 6 AND "startMinute" BETWEEN 0 AND 1439 AND "endMinute" BETWEEN 1 AND 1440
         AND "endMinute" > "startMinute" AND "slotDurationMinutes" BETWEEN 5 AND 240 AND "maxPatients" > 0);
ALTER TABLE "hospital_staff" ADD CONSTRAINT "hospital_staff_shift_chk"
  CHECK (("shiftStartMinute" IS NULL OR "shiftStartMinute" BETWEEN 0 AND 1439)
     AND ("shiftEndMinute" IS NULL OR "shiftEndMinute" BETWEEN 1 AND 1440));
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_tokenNumber_chk" CHECK ("tokenNumber" >= 0);
ALTER TABLE "medical_records" ADD CONSTRAINT "medical_records_size_chk" CHECK ("size" >= 0);
ALTER TABLE "users" ADD CONSTRAINT "users_failedLoginAttempts_chk" CHECK ("failedLoginAttempts" >= 0);
ALTER TABLE "users" ADD CONSTRAINT "users_pinHash_chk" CHECK (length("pinHash") BETWEEN 20 AND 255);
ALTER TABLE "otp_logs" ADD CONSTRAINT "otp_logs_attempts_chk" CHECK ("attempts" BETWEEN 0 AND 20);

-- Lengths -----------------------------------------------------------------------
-- Longer values would fail the cast; they are logged and truncated.
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('users','email',254), ('users','mobile',20), ('users','firstName',100), ('users','lastName',100),
      ('users','licenseNumber',64), ('users','lastLoginIP',45),
      ('hospitals','name',200), ('hospitals','email',254), ('hospitals','phone',20), ('hospitals','altPhone',20),
      ('hospitals','emergencyPhone',20), ('hospitals','registrationNumber',64), ('hospitals','licenseNumber',64),
      ('hospitals','gstin',15), ('hospitals','pincode',6), ('hospitals','city',100), ('hospitals','state',100),
      ('hospitals','addressLine1',300), ('hospitals','addressLine2',300), ('hospitals','website',300),
      ('doctors','fullName',200), ('doctors','email',254), ('doctors','phone',20), ('doctors','medicalCouncilRegNo',64),
      ('doctors','medicalCouncil',200), ('doctors','specialization',200), ('doctors','degree',200),
      ('doctors','bio',4000), ('doctors','clinicPincode',6),
      ('patients','fullName',200), ('patients','phone',20), ('patients','alternatePhone',20), ('patients','email',254),
      ('patients','gender',20), ('patients','bloodGroup',5), ('patients','address',500), ('patients','city',100),
      ('patients','state',100), ('patients','pincode',6), ('patients','aadhaarLast4',4),
      ('appointments','reason',2000), ('appointments','condition',2000), ('appointments','message',2000),
      ('appointments','patientName',200), ('appointments','patientPhone',20), ('appointments','patientEmail',254),
      ('appointments','cancellationReason',1000), ('appointments','consultationNote',20000),
      ('prescriptions','specialInstructions',4000), ('lab_orders','clinicalNotes',4000),
      ('lab_reports','testName',300),
      ('consultation_notes','chiefComplaint',4000), ('consultation_notes','examinationFindings',20000),
      ('consultation_notes','diagnosis',4000), ('consultation_notes','treatmentPlan',20000),
      ('consultation_notes','referral',2000),
      ('notifications','type',50), ('notifications','title',200), ('notifications','message',2000),
      ('notifications','userType',30),
      ('hospital_staff','fullName',200), ('hospital_staff','phone',20), ('hospital_staff','email',254),
      ('doctor_invites','fullName',200), ('doctor_invites','email',254), ('doctor_invites','phone',20),
      ('announcements','title',200), ('announcements','message',5000),
      ('wards','name',100), ('wards','type',50), ('beds','bedNumber',20),
      ('medical_records','title',200), ('medical_records','mimeType',100),
      ('insurance_claims','tpaName',200), ('insurance_claims','policyNumber',64),
      ('pharmacy_items','name',200), ('pharmacy_items','batchNumber',64),
      ('ratings','review',2000), ('medication_reminders','medicineName',200)) AS t(tbl, col, n) LOOP
    EXECUTE format(
      'INSERT INTO "data_quality_issues" ("migration","tableName","rowId","columnName","originalValue","issue")
       SELECT %L, %L, %I::text, %L, left(%I, 200), %L FROM %I WHERE length(%I) > %s',
      '20261002000008_constraints', r.tbl, CASE WHEN r.tbl = 'users' THEN 'userId' ELSE 'id' END,
      r.col, r.col, 'longer than ' || r.n || '; truncated', r.tbl, r.col, r.n);
    EXECUTE format('ALTER TABLE %I ALTER COLUMN %I TYPE VARCHAR(%s) USING left(%I, %s)', r.tbl, r.col, r.n, r.col, r.n);
  END LOOP;
END $$;
