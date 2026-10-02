-- Phase 2 · tenancy (brief §3.4, Audit §7.5): every hospital-scoped row carries a
-- non-null hospitalId. Values are derived from relations; rows that cannot be
-- attributed are assigned to an explicit, suspended QUARANTINE tenant and logged
-- in data_quality_issues (scripts/db/quarantine-report.sql) — never silently
-- attached to a real hospital.
--
-- rollback: ALTER TABLE <t> ALTER COLUMN "hospitalId" DROP NOT NULL for each table
--   below; DROP COLUMN "hospitalId" on consultation_notes, ratings; DROP COLUMN
--   "timeZone" on hospitals; DELETE the quarantine hospital after reattributing rows.

ALTER TABLE "hospitals" ADD COLUMN "timeZone" VARCHAR(64) NOT NULL DEFAULT 'Asia/Kolkata';

INSERT INTO "hospitals" ("id", "name", "email", "registrationNumber", "status", "isActive", "updatedAt")
VALUES ('quarantine-unattributed', 'QUARANTINE — unattributed legacy records', 'quarantine@invalid.local',
        'QUARANTINE', 'suspended', false, CURRENT_TIMESTAMP)
ON CONFLICT ("id") DO NOTHING;

ALTER TABLE "consultation_notes" ADD COLUMN "hospitalId" TEXT;
ALTER TABLE "ratings" ADD COLUMN "hospitalId" TEXT;

-- Derive from the strongest available relation, in order.
UPDATE "appointments" a SET "hospitalId" = d."hospitalId"
  FROM "doctors" d WHERE a."hospitalId" IS NULL AND d."id" = a."doctorId" AND d."hospitalId" IS NOT NULL;
UPDATE "prescriptions" p SET "hospitalId" = a."hospitalId"
  FROM "appointments" a WHERE p."hospitalId" IS NULL AND a."id" = p."appointmentId" AND a."hospitalId" IS NOT NULL;
UPDATE "prescriptions" p SET "hospitalId" = d."hospitalId"
  FROM "doctors" d WHERE p."hospitalId" IS NULL AND d."id" = p."doctorId" AND d."hospitalId" IS NOT NULL;
UPDATE "lab_orders" o SET "hospitalId" = a."hospitalId"
  FROM "appointments" a WHERE o."hospitalId" IS NULL AND a."id" = o."appointmentId" AND a."hospitalId" IS NOT NULL;
UPDATE "lab_orders" o SET "hospitalId" = d."hospitalId"
  FROM "doctors" d WHERE o."hospitalId" IS NULL AND d."id" = o."doctorId" AND d."hospitalId" IS NOT NULL;
UPDATE "lab_reports" r SET "hospitalId" = o."hospitalId"
  FROM "lab_orders" o WHERE r."hospitalId" IS NULL AND o."id" = r."labOrderId" AND o."hospitalId" IS NOT NULL;
UPDATE "consultation_notes" n SET "hospitalId" = a."hospitalId"
  FROM "appointments" a WHERE a."id" = n."appointmentId";
UPDATE "invoices" i SET "hospitalId" = a."hospitalId"
  FROM "appointments" a WHERE i."hospitalId" IS NULL AND a."id" = i."appointmentId" AND a."hospitalId" IS NOT NULL;
UPDATE "ratings" r SET "hospitalId" = a."hospitalId"
  FROM "appointments" a WHERE a."id" = r."appointmentId";

-- Quarantine whatever is still unattributed, and record each row.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['appointments','prescriptions','lab_orders','lab_reports','consultation_notes','invoices','ratings'] LOOP
    EXECUTE format(
      'INSERT INTO "data_quality_issues" ("migration","tableName","rowId","columnName","issue")
       SELECT %L, %L, "id", %L, %L FROM %I WHERE "hospitalId" IS NULL',
      '20261002000003_tenancy', t, 'hospitalId',
      'no hospital derivable from relations; assigned to quarantine tenant', t);
    EXECUTE format('UPDATE %I SET "hospitalId" = %L WHERE "hospitalId" IS NULL', t, 'quarantine-unattributed');
    EXECUTE format('ALTER TABLE %I ALTER COLUMN "hospitalId" SET NOT NULL', t);
  END LOOP;
END $$;
