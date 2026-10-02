-- EXPLAIN (ANALYZE, BUFFERS) for the hot queries named in the audit (Audit §7.1),
-- run against the load dataset (npm run seed:dev && npm run seed:load).
--   psql ... -d medivault_load -f scripts/db/explain-hot-queries.sql
\set QUIET on
SET app.bypass = 'on';
SELECT "doctorId" AS doc, "patientId" AS pat, "hospitalId" AS hosp FROM appointments WHERE "id" = 'load-a-500' \gset
SELECT phone AS phone, email AS email FROM patients WHERE "id" = 'load-p-77' \gset
\set QUIET off

\echo '### Q1 doctor day list: appointments(doctorId, startsAt)'
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF) SELECT * FROM appointments
 WHERE "doctorId" = :'doc' AND "startsAt" >= '2023-06-01 18:30+00' AND "startsAt" < '2023-06-02 18:30+00' ORDER BY "startsAt";

\echo '### Q2 patient history: appointments(patientId, startsAt)'
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF) SELECT * FROM appointments WHERE "patientId" = :'pat' ORDER BY "startsAt" DESC LIMIT 25;

\echo '### Q3 hospital queue: appointments(hospitalId, status, startsAt)'
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF) SELECT * FROM appointments
 WHERE "hospitalId" = :'hosp' AND status = 'scheduled' AND "startsAt" >= '2024-01-01' ORDER BY "startsAt" LIMIT 50;

\echo '### Q4 free-slot check: active slot uniqueness probe'
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF) SELECT 1 FROM appointments
 WHERE "doctorId" = :'doc' AND "startsAt" = '2023-06-02 03:30+00' AND status IN ('scheduled','confirmed','walk_in') AND "deletedAt" IS NULL;

\echo '### Q5 patient lookup by phone / email'
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF) SELECT "id" FROM patients WHERE phone = :'phone';
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF) SELECT "id" FROM patients WHERE email = :'email';

\echo '### Q6 duplicate-patient detection: trigram similarity >= 0.6 on fullName (brief §6 5.13)'
SET pg_trgm.similarity_threshold = 0.6;
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF) SELECT "id", similarity("fullName", 'Meera Iyer L4421') AS s FROM patients
 WHERE "fullName" % 'Meera Iyer L4421' ORDER BY s DESC LIMIT 5;

\echo '### Q7 revenue: invoices(hospitalId, status, paidAt)'
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF) SELECT sum("totalPaise") FROM invoices
 WHERE "hospitalId" = :'hosp' AND status = 'paid' AND "paidAt" >= '2026-01-01';

\echo '### Q8 OTP verification: otp_logs(identifier, type, expiresAt)'
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF) SELECT * FROM otp_logs
 WHERE identifier = 'load17@load.medivault.test' AND type = 'registration' AND "expiresAt" > now() ORDER BY "expiresAt" DESC LIMIT 1;

\echo '### Q9 unread notifications: notifications(userId, read, createdAt)'
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF) SELECT * FROM notifications WHERE "userId" = (SELECT "userId" FROM "users" ORDER BY "userId" LIMIT 1) AND read = false ORDER BY "createdAt" DESC LIMIT 20;

\echo '### Q10 doctor directory: doctors(hospitalId, status, specialization, clinicCity)'
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF) SELECT * FROM doctors
 WHERE "hospitalId" = :'hosp' AND status = 'approved' AND specialization = 'Dermatology';

\echo '### Q11 bed board: beds(hospitalId, status)'
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF) SELECT * FROM beds WHERE "hospitalId" = :'hosp' AND status = 'available';

\echo '### Q12 who opened chart X: access_audit(patientId, occurredAt)'
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF) SELECT * FROM access_audit WHERE "patientId" = :'pat' AND "occurredAt" >= '2026-01-01' ORDER BY "occurredAt";
