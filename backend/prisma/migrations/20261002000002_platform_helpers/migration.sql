-- Phase 2 · extensions and SQL helpers used by later migrations and DB defaults.
-- rollback: DROP TABLE "data_quality_issues"; DROP FUNCTION mv_new_patient_id(),
--   mv_luhn32_check(text), mv_uuidv7(); extensions may stay (harmless).

CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS pg_stat_statements;

-- RFC 9562 UUIDv7 (time-ordered) for primary keys created by raw SQL.
CREATE OR REPLACE FUNCTION mv_uuidv7() RETURNS uuid
LANGUAGE sql VOLATILE AS $$
  SELECT encode(
    set_bit(set_bit(
      overlay(uuid_send(gen_random_uuid())
              placing substring(int8send(floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint) FROM 3)
              FROM 1 FOR 6),
      52, 1), 53, 1),
    'hex')::uuid;
$$;

-- Luhn mod 32 check character over the Crockford base32 alphabet.
CREATE OR REPLACE FUNCTION mv_luhn32_check(body text) RETURNS text
LANGUAGE plpgsql IMMUTABLE STRICT AS $$
DECLARE
  alphabet constant text := '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  factor int := 2;
  total int := 0;
  addend int;
  i int;
BEGIN
  FOR i IN REVERSE length(body)..1 LOOP
    addend := factor * (strpos(alphabet, substr(body, i, 1)) - 1);
    factor := CASE WHEN factor = 2 THEN 1 ELSE 2 END;
    total := total + (addend / 32) + (addend % 32);
  END LOOP;
  RETURN substr(alphabet, ((32 - (total % 32)) % 32) + 1, 1);
END $$;

-- Patient MRN: "MV-" + 9 random Crockford base32 characters + 1 check character.
CREATE OR REPLACE FUNCTION mv_new_patient_id() RETURNS text
LANGUAGE plpgsql VOLATILE AS $$
DECLARE
  alphabet constant text := '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  bytes bytea := gen_random_bytes(9);
  body text := '';
  i int;
BEGIN
  FOR i IN 0..8 LOOP
    body := body || substr(alphabet, (get_byte(bytes, i) % 32) + 1, 1);
  END LOOP;
  RETURN 'MV-' || body || mv_luhn32_check(body);
END $$;

-- Rows a migration could not convert or attribute are recorded here, never silently changed.
CREATE TABLE "data_quality_issues" (
    "id" UUID NOT NULL DEFAULT mv_uuidv7(),
    "migration" VARCHAR(100) NOT NULL,
    "tableName" VARCHAR(100) NOT NULL,
    "rowId" VARCHAR(100) NOT NULL,
    "columnName" VARCHAR(100),
    "originalValue" TEXT,
    "issue" VARCHAR(500) NOT NULL,
    "resolvedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "data_quality_issues_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "data_quality_issues_tableName_rowId_idx" ON "data_quality_issues"("tableName", "rowId");
