-- Runs once, on first start of an empty data directory (docker-entrypoint-initdb.d).
-- Extensions required by the data foundation (brief §3.1). Roles and RLS arrive in Phase 2.
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS pg_stat_statements;
