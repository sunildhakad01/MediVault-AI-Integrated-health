-- Phase 2 · referential integrity, soft delete, optimistic locking (B-24, RT-1, Audit §14.1).
-- - every foreign key except otp_logs.userId becomes ON DELETE RESTRICT: deleting a
--   doctor or patient can never erase third-party clinical, financial or consent history
-- - missing foreign keys added (tenant columns, prescriber/author references)
-- - mutable business tables gain deletedAt/deletedBy/deleteReason and version
--
-- rollback: recreate each FK with its previous ON DELETE rule (CASCADE / SET NULL as
--   listed in the phase2 gate report); DROP the added FKs and columns.

-- 1. existing FKs → RESTRICT ----------------------------------------------------
DO $$
DECLARE r record; def text;
BEGIN
  FOR r IN SELECT c.conname, c.conrelid::regclass AS tbl, pg_get_constraintdef(c.oid) AS d
             FROM pg_constraint c
            WHERE c.contype = 'f' AND c.connamespace = 'public'::regnamespace
              AND c.confdeltype IN ('c', 'n', 'd') AND c.conname <> 'otp_logs_userId_fkey' LOOP
    def := regexp_replace(r.d, 'ON DELETE (CASCADE|SET NULL|SET DEFAULT)', 'ON DELETE RESTRICT');
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', r.tbl, r.conname);
    EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I %s', r.tbl, r.conname, def);
  END LOOP;
END $$;

-- 2. missing FKs (orphans are logged and nulled where the column allows it) -----
DO $$
DECLARE r record; nullable boolean;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('prescriptions','doctorId','doctors','id'), ('prescriptions','hospitalId','hospitals','id'),
      ('lab_orders','doctorId','doctors','id'), ('lab_orders','hospitalId','hospitals','id'),
      ('lab_reports','hospitalId','hospitals','id'),
      ('consultation_notes','patientId','patients','id'), ('consultation_notes','doctorId','doctors','id'),
      ('consultation_notes','hospitalId','hospitals','id'),
      ('invoices','doctorId','doctors','id'), ('invoices','hospitalId','hospitals','id'),
      ('ratings','hospitalId','hospitals','id'),
      ('insurance_claims','hospitalId','hospitals','id'), ('insurance_claims','patientId','patients','id'),
      ('insurance_claims','invoiceId','invoices','id'),
      ('pharmacy_items','hospitalId','hospitals','id'),
      ('beds','hospitalId','hospitals','id'), ('beds','patientId','patients','id'),
      ('medication_reminders','prescriptionId','prescriptions','id')) AS t(tbl, col, ref, refcol) LOOP
    EXECUTE format(
      'INSERT INTO "data_quality_issues" ("migration","tableName","rowId","columnName","originalValue","issue")
       SELECT %L, %L, s."id", %L, s.%I, %L FROM %I s
        WHERE s.%I IS NOT NULL AND NOT EXISTS (SELECT 1 FROM %I p WHERE p.%I = s.%I)',
      '20261002000007_integrity', r.tbl, r.col, r.col, 'reference to missing ' || r.ref,
      r.tbl, r.col, r.ref, r.refcol, r.col);
    SELECT is_nullable = 'YES' INTO nullable FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = r.tbl AND column_name = r.col;
    IF nullable THEN
      EXECUTE format('UPDATE %I s SET %I = NULL WHERE s.%I IS NOT NULL AND NOT EXISTS (SELECT 1 FROM %I p WHERE p.%I = s.%I)',
                     r.tbl, r.col, r.col, r.ref, r.refcol, r.col);
    END IF;
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY (%I) REFERENCES %I(%I) ON DELETE RESTRICT ON UPDATE CASCADE',
                   r.tbl, r.tbl || '_' || r.col || '_fkey', r.col, r.ref, r.refcol);
  END LOOP;
END $$;

-- 3. soft delete + optimistic locking ----------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['users','hospitals','doctors','patients','appointments','prescriptions',
      'lab_orders','lab_reports','consultation_notes','invoices','hospital_departments','doctor_invites',
      'hospital_staff','wards','beds','medical_records','insurance_claims','pharmacy_items','announcements',
      'doctor_availability','medication_reminders','consents'] LOOP
    EXECUTE format('ALTER TABLE %I ADD COLUMN "deletedAt" TIMESTAMPTZ(3), ADD COLUMN "deletedBy" TEXT, '
                   'ADD COLUMN "deleteReason" VARCHAR(500), ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1', t);
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK ("deletedAt" IS NULL OR "deleteReason" IS NOT NULL)',
                   t, t || '_deleteReason_chk');
  END LOOP;
END $$;
