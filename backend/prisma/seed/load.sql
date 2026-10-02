-- npm run seed:load -w backend — performance dataset (brief §6 Phase 2.7):
-- 10 000 synthetic patients and 100 000 appointments spread over the seed doctors.
-- Requires seed:dev first. Run only against a disposable database (medivault_load).
SET app.bypass = 'on';

INSERT INTO "patients" ("id", "fullName", "phone", "email", "dob", "gender", "city", "updatedAt")
SELECT 'load-p-' || g,
       (ARRAY['Aarav','Diya','Kabir','Meera','Rohan','Isha','Vihaan','Anaya','Arjun','Kavya'])[1 + g % 10] || ' ' ||
       (ARRAY['Sharma','Iyer','Khan','Patel','Reddy','Das','Menon','Gupta','Singh','Nair'])[1 + (g / 10) % 10] || ' L' || g,
       '+9195' || lpad(g::text, 8, '0'),
       'load' || g || '@load.medivault.test',
       DATE '1940-01-01' + (g * 7 % 30000),
       CASE WHEN g % 2 = 0 THEN 'female' ELSE 'male' END,
       CASE WHEN g % 2 = 0 THEN 'Indore' ELSE 'Pune' END,
       now()
  FROM generate_series(1, 10000) g
ON CONFLICT ("id") DO NOTHING;

-- Distinct (doctor, slot) pairs: slot index n → day n/8, 09:00 IST + 30 min × (n % 8).
WITH docs AS (
  SELECT "id", "hospitalId", row_number() OVER (ORDER BY "id") - 1 AS di, count(*) OVER () AS nd
    FROM "doctors" WHERE "hospitalId" IN (SELECT "id" FROM "hospitals" WHERE "registrationNumber" LIKE 'SEED-H%')
)
INSERT INTO "appointments" ("id", "patientId", "doctorId", "hospitalId", "startsAt", "endsAt", "status", "consultationType", "updatedAt")
SELECT 'load-a-' || g,
       'load-p-' || (1 + g % 10000),
       d."id", d."hospitalId",
       TIMESTAMPTZ '2023-01-02 03:30:00+00' + ((g / d.nd) / 8) * interval '1 day' + ((g / d.nd) % 8) * interval '30 minutes',
       TIMESTAMPTZ '2023-01-02 04:00:00+00' + ((g / d.nd) / 8) * interval '1 day' + ((g / d.nd) % 8) * interval '30 minutes',
       (ARRAY['completed','completed','completed','scheduled','cancelled','no_show','confirmed'])[1 + g % 7]::"AppointmentStatus",
       (CASE WHEN g % 3 = 0 THEN 'online' ELSE 'in_person' END)::"ConsultationType",
       now()
  FROM generate_series(0, 99999) g
  JOIN docs d ON d.di = g % d.nd
ON CONFLICT ("id") DO NOTHING;

-- Directory of 1 000 additional synthetic doctors across both seed hospitals.
INSERT INTO "doctors" ("id", "fullName", "email", "hospitalId", "status", "specialization", "clinicCity", "updatedAt")
SELECT 'load-d-' || g, 'Dr. Load ' || g, 'load-d-' || g || '@load.medivault.test',
       (SELECT "id" FROM "hospitals" WHERE "registrationNumber" = 'SEED-H' || (1 + g % 2)),
       (ARRAY['approved','approved','approved','pending_admin','suspended'])[1 + g % 5]::"DoctorStatus",
       (ARRAY['General Medicine','Dermatology','Cardiology','Paediatrics','Physiotherapy','Dental / BDS','Orthopaedics','ENT'])[1 + g % 8],
       (ARRAY['Indore','Pune','Bhopal','Nagpur'])[1 + g % 4], now()
  FROM generate_series(1, 1000) g
ON CONFLICT ("id") DO NOTHING;

-- 50 000 invoices for the first 50 000 load appointments (serials 1..50 000 per hospital/FY bucket).
INSERT INTO "invoices" ("id", "patientId", "doctorId", "hospitalId", "appointmentId", "subtotalPaise", "gstAmountPaise",
                        "totalPaise", "gstRateBp", "status", "paidAt", "financialYear", "invoiceNumber", "updatedAt")
SELECT 'load-i-' || g, a."patientId", a."doctorId", a."hospitalId", a."id", 50000, 9000, 59000, 1800,
       (CASE WHEN g % 4 = 0 THEN 'sent' ELSE 'paid' END)::"InvoiceStatus",
       CASE WHEN g % 4 = 0 THEN NULL ELSE a."startsAt" + interval '1 hour' END,
       'LOAD', 'INV/LOAD/' || lpad(g::text, 7, '0'), now()
  FROM generate_series(0, 49999) g JOIN "appointments" a ON a."id" = 'load-a-' || g
ON CONFLICT ("id") DO NOTHING;

-- 2 000 beds in 40 wards.
INSERT INTO "wards" ("id", "hospitalId", "name", "type", "totalBeds", "updatedAt")
SELECT 'load-w-' || g, (SELECT "id" FROM "hospitals" WHERE "registrationNumber" = 'SEED-H' || (1 + g % 2)),
       'Ward ' || g, 'general', 50, now()
  FROM generate_series(1, 40) g ON CONFLICT ("id") DO NOTHING;
INSERT INTO "beds" ("id", "wardId", "hospitalId", "bedNumber", "status", "updatedAt")
SELECT 'load-b-' || w || '-' || b, 'load-w-' || w, (SELECT "hospitalId" FROM "wards" WHERE "id" = 'load-w-' || w),
       'B' || b, (ARRAY['available','occupied','occupied','maintenance'])[1 + b % 4]::"BedStatus", now()
  FROM generate_series(1, 40) w, generate_series(1, 50) b ON CONFLICT ("id") DO NOTHING;

-- 50 000 OTP log rows, 100 000 notifications, 100 000 access-audit rows.
INSERT INTO "otp_logs" ("sessionId", "identifier", "otpHash", "type", "expiresAt", "createdAt")
SELECT 'load-s-' || g, 'load' || (g % 10000) || '@load.medivault.test', repeat('h', 60),
       (ARRAY['registration','forgot_pin','admin_2fa'])[1 + g % 3]::"OtpType",
       now() - (g % 1000) * interval '1 minute', now() - (g % 1000) * interval '1 minute' - interval '5 minutes'
  FROM generate_series(1, 50000) g
ON CONFLICT ("sessionId") DO NOTHING;
INSERT INTO "notifications" ("id", "userId", "userType", "type", "title", "message", "read", "createdAt")
SELECT 'load-n-' || g, (SELECT "userId" FROM "users" ORDER BY "userId" LIMIT 1 OFFSET (g % 40)), 'patient', 'appointment',
       'Synthetic notification', 'Load-test message ' || g, g % 3 = 0, now() - g * interval '1 minute'
  FROM generate_series(1, 100000) g ON CONFLICT ("id") DO NOTHING;
-- Audit rows are append-only; load them once.
INSERT INTO "access_audit" ("actorUserId", "actorRole", "actingHospitalId", "patientId", "resourceType", "resourceId",
                            "action", "basis", "decision", "occurredAt")
SELECT 'load-actor-' || (g % 200), 'doctor', a."hospitalId", a."patientId", 'Appointment', a."id",
       'READ', 'SELF', 'ALLOW', a."startsAt"
  FROM generate_series(0, 99999) g JOIN "appointments" a ON a."id" = 'load-a-' || g
 WHERE NOT EXISTS (SELECT 1 FROM "access_audit" WHERE "actorUserId" LIKE 'load-actor-%');

ANALYZE;
SELECT (SELECT count(*) FROM patients) AS patients, (SELECT count(*) FROM appointments) AS appointments,
       (SELECT count(*) FROM invoices) AS invoices, (SELECT count(*) FROM notifications) AS notifications,
       (SELECT count(*) FROM access_audit) AS access_audit;
