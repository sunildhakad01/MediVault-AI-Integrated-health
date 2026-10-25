-- Phase 12.2 · mv_monitor: the role the Prometheus postgres exporter connects as.
-- pg_monitor only: server statistics (pg_stat_activity, pg_stat_archiver, pg_stat_database …),
-- no table privileges at all — it cannot read a single row of application data.
-- Its password is set at first start (infra/postgres/init/02-roles.sh, MV_MONITOR_PASSWORD) or,
-- on an existing database, by an operator:  ALTER ROLE mv_monitor LOGIN PASSWORD '…';
--
-- rollback: REVOKE pg_monitor FROM mv_monitor; DROP ROLE mv_monitor;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mv_monitor') THEN
    CREATE ROLE mv_monitor NOLOGIN;
  END IF;
END $$;
GRANT pg_monitor TO mv_monitor;
REVOKE ALL ON SCHEMA public FROM mv_monitor;
