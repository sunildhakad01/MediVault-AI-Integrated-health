-- Phase 2 · legacy cleanup (brief §3.2, Audit §7.6).
-- Drops the Sequelize-era PascalCase tables and their enum types, two orphan
-- tables, and the legacy superuser role that owned them. Moves the AI-Vaidya
-- CSV tables (aikosh_*) into their own schema so `public` is fully managed by
-- Prisma and the read-only AI role can be scoped to one schema.
-- A pg_dump of the database was taken before this migration ran (phase2 gate report).
--
-- rollback: restore the dropped objects from the pre-migration pg_dump
--   (pg_restore --table=<name>); move aikosh tables back with
--   ALTER TABLE aikosh.<t> SET SCHEMA public; CREATE ROLE medivault_user only if needed.

DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT tablename FROM pg_tables
           WHERE schemaname = 'public' AND tablename ~ '^[A-Z]' LOOP
    EXECUTE format('DROP TABLE IF EXISTS public.%I CASCADE', r.tablename);
  END LOOP;
  FOR r IN SELECT t.typname FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
           WHERE n.nspname = 'public' AND t.typtype = 'e' AND t.typname LIKE 'enum\_%' LOOP
    EXECUTE format('DROP TYPE IF EXISTS public.%I CASCADE', r.typname);
  END LOOP;
END $$;

DROP TABLE IF EXISTS public."sequences";
DROP TABLE IF EXISTS public."national_hospital_directory";

CREATE SCHEMA IF NOT EXISTS aikosh;
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename LIKE 'aikosh\_%' LOOP
    EXECUTE format('ALTER TABLE public.%I SET SCHEMA aikosh', r.tablename);
  END LOOP;
END $$;

-- The legacy role was a SUPERUSER with a password from the Sequelize era (N-15).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'medivault_user') THEN
    EXECUTE 'REASSIGN OWNED BY medivault_user TO CURRENT_USER';
    EXECUTE 'DROP OWNED BY medivault_user';
    BEGIN
      EXECUTE 'DROP ROLE medivault_user';
    EXCEPTION WHEN dependent_objects_still_exist THEN
      -- owns objects in another database; strip its privileges instead
      EXECUTE 'ALTER ROLE medivault_user NOSUPERUSER NOLOGIN';
    END;
  END IF;
END $$;
