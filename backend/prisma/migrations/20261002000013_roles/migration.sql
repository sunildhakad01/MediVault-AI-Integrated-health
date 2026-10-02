-- Phase 2 · database roles and privileges (brief §6 Phase 2.3).
-- Roles are created NOLOGIN here so the migration is reproducible on any cluster;
-- infra/postgres/init/02-roles.sh (first start) or scripts/db/set-role-passwords.sh
-- (existing clusters) enables LOGIN with passwords from the environment.
--
--   mv_owner              owns every object; used only to run migrations
--   mv_app                API/worker runtime: DML, no DDL, no DELETE on protected tables
--   mv_audit_sealer       seals audit rows: UPDATE of (prevHash, rowHash, sealedAt) only
--   mv_ai_ro              AI-Vaidya text-to-SQL: SELECT on schema aikosh only
--   mv_backup             pgBackRest: replication + backup functions
--   mv_readonly_reporting SELECT on non-PHI reference / operational tables
--
-- From the next migration on, run `prisma migrate deploy` as mv_owner.
-- Data migrations must `SET LOCAL app.bypass = 'on'` (row-level security, migration 14).
--
-- rollback: REASSIGN OWNED BY mv_owner TO <previous owner>; REVOKE ALL ... FROM each role;
--   DROP ROLE each role (after DROP OWNED in every database).

DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['mv_owner','mv_app','mv_audit_sealer','mv_ai_ro','mv_backup','mv_readonly_reporting'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('CREATE ROLE %I NOLOGIN', r);
    END IF;
  END LOOP;
END $$;
ALTER ROLE mv_backup REPLICATION;

-- Nobody but the owner creates objects.
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
REVOKE ALL ON SCHEMA aikosh FROM PUBLIC;

-- Ownership ---------------------------------------------------------------------------------
ALTER SCHEMA aikosh OWNER TO mv_owner;
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT schemaname, tablename FROM pg_tables WHERE schemaname IN ('public', 'aikosh') LOOP
    EXECUTE format('ALTER TABLE %I.%I OWNER TO mv_owner', r.schemaname, r.tablename);
  END LOOP;
  FOR r IN SELECT sequence_schema AS s, sequence_name AS n FROM information_schema.sequences
            WHERE sequence_schema IN ('public', 'aikosh')
              AND NOT EXISTS (SELECT 1 FROM pg_depend d JOIN pg_class c ON c.oid = d.objid
                               WHERE c.relname = sequence_name AND d.deptype = 'a') LOOP
    EXECUTE format('ALTER SEQUENCE %I.%I OWNER TO mv_owner', r.s, r.n);
  END LOOP;
  FOR r IN SELECT p.oid::regprocedure AS sig FROM pg_proc p
            WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'mv\_%' LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO mv_owner', r.sig);
  END LOOP;
  FOR r IN SELECT t.typname FROM pg_type t
            WHERE t.typnamespace = 'public'::regnamespace AND t.typtype = 'e' LOOP
    EXECUTE format('ALTER TYPE public.%I OWNER TO mv_owner', r.typname);
  END LOOP;
END $$;
GRANT CREATE, USAGE ON SCHEMA public TO mv_owner;

-- mv_app ---------------------------------------------------------------------------------------
GRANT USAGE ON SCHEMA public TO mv_app;
GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA public TO mv_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO mv_app;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO mv_app;

-- Append-only / immutable tables: INSERT + SELECT only.
REVOKE UPDATE ON "access_audit", "admin_audit", "ai_audit", "consent_events", "clinical_record_versions",
                 "data_quality_issues" FROM mv_app;

-- Operational tables the API may hard-delete (everything else keeps history via soft delete).
GRANT DELETE ON "otp_logs", "notifications", "idempotency_keys", "auth_sessions", "outbox_events",
                "doctor_leaves", "doctor_availability", "medication_reminders", "hospital_departments",
                "doctor_invites", "specializations", "config_departments", "insurance_providers",
                "system_config", "announcements", "fabric_pending_queue" TO mv_app;

ALTER DEFAULT PRIVILEGES FOR ROLE mv_owner IN SCHEMA public GRANT SELECT, INSERT, UPDATE ON TABLES TO mv_app;
ALTER DEFAULT PRIVILEGES FOR ROLE mv_owner IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO mv_app;
ALTER DEFAULT PRIVILEGES FOR ROLE mv_owner IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO mv_app;

-- mv_audit_sealer ------------------------------------------------------------------------------
GRANT USAGE ON SCHEMA public TO mv_audit_sealer;
GRANT SELECT ON "access_audit", "admin_audit", "ai_audit" TO mv_audit_sealer;
GRANT UPDATE ("prevHash", "rowHash", "sealedAt") ON "access_audit", "admin_audit", "ai_audit" TO mv_audit_sealer;

-- mv_ai_ro -------------------------------------------------------------------------------------
GRANT USAGE ON SCHEMA aikosh TO mv_ai_ro;
GRANT SELECT ON ALL TABLES IN SCHEMA aikosh TO mv_ai_ro;
ALTER DEFAULT PRIVILEGES FOR ROLE mv_owner IN SCHEMA aikosh GRANT SELECT ON TABLES TO mv_ai_ro;

-- mv_readonly_reporting (no PHI) ---------------------------------------------------------------
GRANT USAGE ON SCHEMA public TO mv_readonly_reporting;
GRANT SELECT ON "hospitals", "doctors", "specializations", "config_departments", "insurance_providers",
                "hospital_departments", "wards", "instrument_registry", "terminology_concepts",
                "terminology_value_sets", "terminology_value_set_members", "terminology_mappings"
             TO mv_readonly_reporting;

-- mv_backup ------------------------------------------------------------------------------------
GRANT pg_read_all_settings TO mv_backup;
GRANT EXECUTE ON FUNCTION pg_backup_start(text, boolean) TO mv_backup;
GRANT EXECUTE ON FUNCTION pg_backup_stop(boolean) TO mv_backup;
GRANT EXECUTE ON FUNCTION pg_switch_wal() TO mv_backup;
GRANT EXECUTE ON FUNCTION pg_create_restore_point(text) TO mv_backup;
