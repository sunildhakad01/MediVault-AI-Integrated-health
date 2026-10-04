-- Migration ownership (found in the Phase 7 gate run on a fresh database).
-- Dev, the test databases and the first deploy run migrations as the bootstrap superuser
-- (a fresh PostgreSQL 15+ gives ordinary roles no CREATE on schema public, and roles do not
-- exist before migration 13). Objects created after migration 13 were therefore owned by that
-- superuser instead of mv_owner, and mv_owner — subject to FORCE ROW LEVEL SECURITY — would
-- have seen no rows in data migrations (export guards counting 0) if a pipeline ran it.
--   1. mv_owner may run migrations: BYPASSRLS (it is never an application connection) and
--      CREATE on schema public.
--   2. Every object not owned by mv_owner or mv_definer, and not part of an extension, is
--      reassigned to mv_owner.
--   3. An event trigger hands every object a migration creates in public to mv_owner,
--      whichever role runs it (created only when this runs as a superuser).
-- rollback: DROP EVENT TRIGGER mv_assign_owner; DROP FUNCTION mv_assign_owner();
--   ALTER ROLE mv_owner NOBYPASSRLS; REVOKE CREATE ON SCHEMA public FROM mv_owner.

DO $do$
BEGIN
  IF (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
    ALTER ROLE mv_owner BYPASSRLS;
  ELSE
    RAISE NOTICE 'not a superuser: mv_owner BYPASSRLS must be granted by the database administrator';
  END IF;
END $do$;
GRANT CREATE, USAGE ON SCHEMA public TO mv_owner;

DO $do$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT c.oid::regclass AS obj, c.relkind
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'S')
      AND pg_get_userbyid(c.relowner) NOT IN ('mv_owner')
      AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype IN ('e', 'a', 'i'))
  LOOP
    EXECUTE format(CASE WHEN r.relkind = 'S' THEN 'ALTER SEQUENCE %s OWNER TO mv_owner'
                        WHEN r.relkind = 'v' THEN 'ALTER VIEW %s OWNER TO mv_owner'
                        WHEN r.relkind = 'm' THEN 'ALTER MATERIALIZED VIEW %s OWNER TO mv_owner'
                        ELSE 'ALTER TABLE %s OWNER TO mv_owner' END, r.obj);
  END LOOP;
  FOR r IN
    SELECT t.oid::regtype AS obj
    FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE n.nspname = 'public' AND t.typtype IN ('e', 'd', 'c')
      AND (t.typtype <> 'c' OR (SELECT relkind FROM pg_class WHERE oid = t.typrelid) = 'c')
      AND pg_get_userbyid(t.typowner) <> 'mv_owner'
      AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_type'::regclass AND d.objid = t.oid AND d.deptype = 'e')
  LOOP
    EXECUTE format('ALTER TYPE %s OWNER TO mv_owner', r.obj);
  END LOOP;
  FOR r IN
    SELECT p.oid::regprocedure AS obj
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND pg_get_userbyid(p.proowner) NOT IN ('mv_owner', 'mv_definer')
      AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
  LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO mv_owner', r.obj);
  END LOOP;
END $do$;

-- Ownership of whatever a later migration creates (only CREATE commands: an explicit
-- ALTER … OWNER TO mv_definer in a migration is left alone).
CREATE OR REPLACE FUNCTION mv_assign_owner() RETURNS event_trigger LANGUAGE plpgsql AS $fn$
DECLARE obj record;
BEGIN
  FOR obj IN SELECT * FROM pg_event_trigger_ddl_commands() WHERE schema_name = 'public' AND NOT in_extension LOOP
    IF obj.object_type IN ('table', 'view', 'materialized view', 'sequence', 'type', 'function') THEN
      EXECUTE format('ALTER %s %s OWNER TO mv_owner', upper(obj.object_type), obj.object_identity);
    END IF;
  END LOOP;
END $fn$;

DO $do$
BEGIN
  IF (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
    DROP EVENT TRIGGER IF EXISTS mv_assign_owner;
    CREATE EVENT TRIGGER mv_assign_owner ON ddl_command_end
      WHEN TAG IN ('CREATE TABLE', 'CREATE TABLE AS', 'CREATE VIEW', 'CREATE MATERIALIZED VIEW',
                   'CREATE SEQUENCE', 'CREATE TYPE', 'CREATE FUNCTION')
      EXECUTE FUNCTION mv_assign_owner();
  ELSE
    RAISE NOTICE 'not a superuser: event trigger mv_assign_owner not created (objects will be owned by the migration role)';
  END IF;
END $do$;
