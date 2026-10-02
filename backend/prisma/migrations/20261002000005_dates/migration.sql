-- Phase 2 · dates and times (Audit §7.6 DB-1): no dates stored as strings.
-- - every timestamp column becomes timestamptz (values were written as UTC by Prisma)
-- - appointments: appointmentDate + slotStart/slotEnd strings → startsAt/endsAt
--   instants, interpreted in the hospital's time zone
-- - clinic-local calendar dates → date
-- - weekly schedule / shift times → minutes after midnight (0..1440)
-- Unparseable values become NULL and are logged in data_quality_issues.
--
-- rollback: re-add the text columns and fill them with to_char(...) of the new
--   columns (e.g. to_char("startsAt" AT TIME ZONE h."timeZone", 'YYYY-MM-DD'));
--   timestamptz → timestamp via USING col AT TIME ZONE 'UTC'.

-- Safe parsers ---------------------------------------------------------------
CREATE OR REPLACE FUNCTION mv_try_date(v text) RETURNS date
LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  IF v IS NULL OR btrim(v) = '' THEN RETURN NULL; END IF;
  IF v ~ '^\d{4}-\d{2}-\d{2}' THEN RETURN substr(v, 1, 10)::date; END IF;
  IF v ~ '^\d{2}/\d{2}/\d{4}$' THEN RETURN to_date(v, 'DD/MM/YYYY'); END IF;
  RETURN NULL;
EXCEPTION WHEN others THEN RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION mv_try_minutes(v text) RETURNS integer
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE h int; m int; ampm text;
BEGIN
  IF v IS NULL OR btrim(v) = '' THEN RETURN NULL; END IF;
  IF v !~* '^\s*\d{1,2}:\d{2}\s*(am|pm)?\s*$' THEN RETURN NULL; END IF;
  h := split_part(btrim(v), ':', 1)::int;
  m := substr(split_part(btrim(v), ':', 2), 1, 2)::int;
  ampm := lower(substring(v FROM '(?i)(am|pm)'));
  IF ampm = 'pm' AND h < 12 THEN h := h + 12; END IF;
  IF ampm = 'am' AND h = 12 THEN h := 0; END IF;
  IF h > 23 OR m > 59 THEN RETURN NULL; END IF;
  RETURN h * 60 + m;
END $$;

-- 1. timestamp → timestamptz everywhere ----------------------------------------
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT table_name, column_name FROM information_schema.columns
           WHERE table_schema = 'public' AND data_type = 'timestamp without time zone' LOOP
    EXECUTE format('ALTER TABLE %I ALTER COLUMN %I TYPE TIMESTAMPTZ(3) USING %I AT TIME ZONE ''UTC''',
                   r.table_name, r.column_name, r.column_name);
  END LOOP;
END $$;

-- 2. appointments: string date + slot → instants ------------------------------
ALTER TABLE "appointments" ADD COLUMN "startsAt" TIMESTAMPTZ(3);
ALTER TABLE "appointments" ADD COLUMN "endsAt" TIMESTAMPTZ(3);

UPDATE "appointments" a SET
  "startsAt" = ((mv_try_date(a."appointmentDate") + make_interval(mins => COALESCE(mv_try_minutes(a."slotStart"), 0)))::timestamp
                AT TIME ZONE h."timeZone"),
  "endsAt"   = ((mv_try_date(a."appointmentDate") + make_interval(mins => COALESCE(mv_try_minutes(a."slotEnd"),
                  COALESCE(mv_try_minutes(a."slotStart"), 0) + 30)))::timestamp AT TIME ZONE h."timeZone")
  FROM "hospitals" h
 WHERE h."id" = a."hospitalId" AND mv_try_date(a."appointmentDate") IS NOT NULL;

INSERT INTO "data_quality_issues" ("migration","tableName","rowId","columnName","originalValue","issue")
SELECT '20261002000005_dates', 'appointments', "id", 'appointmentDate', "appointmentDate",
       'unparseable appointment date; startsAt set to createdAt'
  FROM "appointments" WHERE "startsAt" IS NULL;
INSERT INTO "data_quality_issues" ("migration","tableName","rowId","columnName","originalValue","issue")
SELECT '20261002000005_dates', 'appointments', "id", 'slotStart', "slotStart",
       'missing/unparseable slot start; 00:00 local assumed'
  FROM "appointments" WHERE "startsAt" IS NOT NULL AND mv_try_minutes("slotStart") IS NULL;
UPDATE "appointments" SET "startsAt" = "createdAt", "endsAt" = "createdAt" + interval '30 minutes'
 WHERE "startsAt" IS NULL;

ALTER TABLE "appointments" ALTER COLUMN "startsAt" SET NOT NULL;
ALTER TABLE "appointments" ALTER COLUMN "endsAt" SET NOT NULL;
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_endsAt_after_startsAt_chk" CHECK ("endsAt" > "startsAt");
ALTER TABLE "appointments" DROP COLUMN "appointmentDate";
ALTER TABLE "appointments" DROP COLUMN "slotStart";
ALTER TABLE "appointments" DROP COLUMN "slotEnd";

-- 3. calendar dates -------------------------------------------------------------
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('patients','dob'), ('doctors','dateOfBirth'), ('doctors','joiningDate'),
      ('prescriptions','followUpDate'), ('consultation_notes','followUpDate'),
      ('lab_reports','reportDate'), ('doctor_leaves','leaveDate')) AS t(tbl, col) LOOP
    EXECUTE format(
      'INSERT INTO "data_quality_issues" ("migration","tableName","rowId","columnName","originalValue","issue")
       SELECT %L, %L, "id"::text, %L, %I, %L FROM %I WHERE %I IS NOT NULL AND btrim(%I) <> '''' AND mv_try_date(%I) IS NULL',
      '20261002000005_dates', r.tbl, r.col, r.col, 'unparseable date; set to NULL', r.tbl, r.col, r.col, r.col);
    EXECUTE format('ALTER TABLE %I ALTER COLUMN %I TYPE DATE USING mv_try_date(%I)', r.tbl, r.col, r.col);
  END LOOP;
END $$;

-- A leave without a date is meaningless; any that failed conversion were logged above.
DELETE FROM "doctor_leaves" WHERE "leaveDate" IS NULL;
ALTER TABLE "doctor_leaves" ALTER COLUMN "leaveDate" SET NOT NULL;

-- 4. times of day → minutes after midnight -------------------------------------
ALTER TABLE "doctor_availability" ADD COLUMN "startMinute" INTEGER;
ALTER TABLE "doctor_availability" ADD COLUMN "endMinute" INTEGER;
UPDATE "doctor_availability" SET "startMinute" = mv_try_minutes("startTime"), "endMinute" = mv_try_minutes("endTime");
INSERT INTO "data_quality_issues" ("migration","tableName","rowId","columnName","originalValue","issue")
SELECT '20261002000005_dates', 'doctor_availability', "id", 'startTime/endTime', "startTime" || '-' || "endTime",
       'unparseable schedule window; row deactivated with 09:00-17:00 placeholder'
  FROM "doctor_availability" WHERE "startMinute" IS NULL OR "endMinute" IS NULL OR "endMinute" <= "startMinute";
UPDATE "doctor_availability" SET "startMinute" = 540, "endMinute" = 1020, "isActive" = false
 WHERE "startMinute" IS NULL OR "endMinute" IS NULL OR "endMinute" <= "startMinute";
ALTER TABLE "doctor_availability" ALTER COLUMN "startMinute" SET NOT NULL;
ALTER TABLE "doctor_availability" ALTER COLUMN "endMinute" SET NOT NULL;
ALTER TABLE "doctor_availability" DROP COLUMN "startTime";
ALTER TABLE "doctor_availability" DROP COLUMN "endTime";

ALTER TABLE "hospital_staff" ADD COLUMN "shiftStartMinute" INTEGER;
ALTER TABLE "hospital_staff" ADD COLUMN "shiftEndMinute" INTEGER;
UPDATE "hospital_staff" SET "shiftStartMinute" = mv_try_minutes("shiftStart"), "shiftEndMinute" = mv_try_minutes("shiftEnd");
ALTER TABLE "hospital_staff" DROP COLUMN "shiftStart";
ALTER TABLE "hospital_staff" DROP COLUMN "shiftEnd";
