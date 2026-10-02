-- Phase 2 · connection timeouts per role (brief §6 Phase 2.5).
-- API requests: statements ≤ 10 s; any session idle inside a transaction is killed
-- after 30 s (a stuck request must never hold row locks). Worker jobs raise their
-- own limit to 120 s with SET LOCAL inside the system context.
-- Role settings are cluster-wide and apply to new sessions.
--
-- rollback: ALTER ROLE <role> RESET statement_timeout; ALTER ROLE <role> RESET
--   idle_in_transaction_session_timeout; ALTER ROLE <role> RESET lock_timeout.

ALTER ROLE mv_app SET statement_timeout = '10s';
ALTER ROLE mv_app SET lock_timeout = '5s';
ALTER ROLE mv_app SET idle_in_transaction_session_timeout = '30s';
ALTER ROLE mv_audit_sealer SET statement_timeout = '120s';
ALTER ROLE mv_audit_sealer SET idle_in_transaction_session_timeout = '30s';
ALTER ROLE mv_ai_ro SET statement_timeout = '3s';
ALTER ROLE mv_ai_ro SET default_transaction_read_only = on;
ALTER ROLE mv_readonly_reporting SET statement_timeout = '60s';
ALTER ROLE mv_readonly_reporting SET default_transaction_read_only = on;
