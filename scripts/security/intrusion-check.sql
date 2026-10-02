-- Intrusion check (brief §4.3, Audit §27.1). READ-ONLY. Run against any environment
-- that was ever reachable while B-01 (anonymous admin registration) and B-02
-- (forgeable x-admin-session header) were live.
--   psql "$DATABASE_URL" -f scripts/security/intrusion-check.sql
-- Output masks contact details; investigate flagged userIds directly in the DB.

\echo '== 1. Privileged accounts (admin / hospital_admin) =='
SELECT "userId", "userType", role,
       COALESCE('***@' || split_part(email, '@', 2), '-') AS email_domain,
       "isEmailVerified", "isMobileVerified", "isActive", "createdAt", "lastLoginAt"
FROM users
WHERE "userType" IN ('admin', 'hospital_admin')
ORDER BY "createdAt";

\echo '== 2. Admin accounts created through public registration (pinSalt empty, no seed marker) =='
SELECT "userId", "createdAt", "lastLoginAt",
       metadata ->> 'firstLoginCompleted' AS seeded_marker
FROM users
WHERE "userType" = 'admin'
  AND COALESCE(metadata ->> 'firstLoginCompleted', 'false') <> 'true'
ORDER BY "createdAt";

\echo '== 3. Admin audit rows whose actor is not a real admin userId (forged via x-admin-session or fallback literal) =='
SELECT l."adminId", count(*) AS rows, min(l."createdAt") AS first_seen, max(l."createdAt") AS last_seen,
       array_agg(DISTINCT l.action) AS actions
FROM admin_audit_logs l
LEFT JOIN users u ON u."userId" = l."adminId" AND u."userType" = 'admin'
WHERE u."userId" IS NULL
GROUP BY l."adminId"
ORDER BY rows DESC;

\echo '== 4. Hospitals / doctors approved by an actor that is not a real admin =='
SELECT 'hospital' AS kind, h.id, h.status::text AS status, h."verifiedByAdminId" AS verifier, h."verifiedAt"
FROM hospitals h
LEFT JOIN users u ON u."userId" = h."verifiedByAdminId" AND u."userType" = 'admin'
WHERE h."verifiedByAdminId" IS NOT NULL AND u."userId" IS NULL
UNION ALL
SELECT 'doctor', d.id, d.status::text, d."verifiedById", d."verifiedAt"
FROM doctors d
LEFT JOIN users u ON u."userId" = d."verifiedById" AND u."userType" IN ('admin', 'hospital_admin')
WHERE d."verifiedById" IS NOT NULL AND u."userId" IS NULL;

\echo '== 5. Profiles bound to a user of a different type (N-01 profile squatting) =='
SELECT 'doctor' AS profile, d.id, d."userId", u."userType"
FROM doctors d JOIN users u ON u."userId" = d."userId"
WHERE u."userType" <> 'doctor'
UNION ALL
SELECT 'patient', p.id, p."userId", u."userType"
FROM patients p JOIN users u ON u."userId" = p."userId"
WHERE u."userType" <> 'patient';
