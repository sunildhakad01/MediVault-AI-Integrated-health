-- Phase 2 · append-only audit tables (B-21, B-22 storage; brief §6 Phase 4.5–4.7).
-- Rows are written in the same transaction as the access they describe. Rows can
-- never be deleted or truncated; the only permitted UPDATE is the one-time seal
-- that fills prevHash / rowHash / sealedAt (worker job `audit.seal`, Phase 4).
-- The application role gets INSERT + SELECT only (migration 13).
--
-- rollback: DROP TABLE "access_audit", "admin_audit", "ai_audit"; DROP FUNCTION mv_audit_guard();
--   DROP TYPE "AuditAction", "AuditDecision", "AccessBasis", "AiDecision".
--   Never run in production: these tables are legal records.

CREATE TYPE "AuditAction" AS ENUM ('READ', 'CREATE', 'UPDATE', 'SIGN', 'AMEND', 'EXPORT', 'PRINT', 'DOWNLOAD', 'BREAK_GLASS', 'DENIED');
CREATE TYPE "AuditDecision" AS ENUM ('ALLOW', 'DENY');
CREATE TYPE "AccessBasis" AS ENUM ('CONSENT', 'BREAK_GLASS', 'SELF', 'NONE');
CREATE TYPE "AiDecision" AS ENUM ('ANSWERED', 'CACHE_HIT', 'DEGRADED', 'REFUSED', 'BLOCKED_INJECTION', 'BLOCKED_SAFETY', 'CONSENT_DENIED', 'EMERGENCY', 'ERROR');

CREATE OR REPLACE FUNCTION mv_audit_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR TG_OP = 'TRUNCATE' THEN
    RAISE EXCEPTION '% is append-only: % is not allowed', TG_TABLE_NAME, TG_OP USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- UPDATE: only the first seal of the hash columns.
  IF OLD."sealedAt" IS NOT NULL
     OR NEW."sealedAt" IS NULL OR NEW."rowHash" IS NULL
     OR (to_jsonb(NEW) - 'prevHash' - 'rowHash' - 'sealedAt') <> (to_jsonb(OLD) - 'prevHash' - 'rowHash' - 'sealedAt') THEN
    RAISE EXCEPTION '% is append-only: rows may only be sealed once', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;

CREATE TABLE "access_audit" (
    "id" UUID NOT NULL DEFAULT mv_uuidv7(),
    "seq" BIGSERIAL NOT NULL,
    "occurredAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "requestId" VARCHAR(64),
    "actorUserId" TEXT,
    "actorRole" VARCHAR(30) NOT NULL,
    "actingHospitalId" TEXT,
    "patientId" TEXT,
    "resourceType" VARCHAR(60) NOT NULL,
    "resourceId" VARCHAR(100),
    "action" "AuditAction" NOT NULL,
    "purpose" VARCHAR(40),
    "basis" "AccessBasis" NOT NULL,
    "consentGrantId" UUID,
    "breakGlassId" UUID,
    "decision" "AuditDecision" NOT NULL,
    "denyReason" VARCHAR(200),
    "ip" INET,
    "userAgentHash" CHAR(64),
    "resultCount" INTEGER,
    "beforeHash" CHAR(64),
    "afterHash" CHAR(64),
    "prevHash" CHAR(64),
    "rowHash" CHAR(64),
    "sealedAt" TIMESTAMPTZ(3),
    CONSTRAINT "access_audit_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "access_audit_deny_chk" CHECK ("decision" = 'ALLOW' OR "denyReason" IS NOT NULL),
    CONSTRAINT "access_audit_basis_chk" CHECK (("basis" <> 'CONSENT' OR "consentGrantId" IS NOT NULL)
                                           AND ("basis" <> 'BREAK_GLASS' OR "breakGlassId" IS NOT NULL))
);
CREATE UNIQUE INDEX "access_audit_seq_key" ON "access_audit"("seq");
CREATE INDEX "access_audit_patientId_occurredAt_idx" ON "access_audit"("patientId", "occurredAt");
CREATE INDEX "access_audit_actorUserId_occurredAt_idx" ON "access_audit"("actorUserId", "occurredAt");
CREATE INDEX "access_audit_resourceType_resourceId_idx" ON "access_audit"("resourceType", "resourceId");
CREATE INDEX "access_audit_actingHospitalId_occurredAt_idx" ON "access_audit"("actingHospitalId", "occurredAt");
CREATE INDEX "access_audit_unsealed_idx" ON "access_audit"("seq") WHERE "sealedAt" IS NULL;

CREATE TABLE "admin_audit" (
    "id" UUID NOT NULL DEFAULT mv_uuidv7(),
    "seq" BIGSERIAL NOT NULL,
    "occurredAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "requestId" VARCHAR(64),
    "actorUserId" TEXT NOT NULL,
    "actorRole" VARCHAR(30) NOT NULL,
    "actingHospitalId" TEXT,
    "action" VARCHAR(100) NOT NULL,
    "targetType" VARCHAR(60) NOT NULL,
    "targetId" VARCHAR(100),
    "before" JSONB,
    "after" JSONB,
    "reason" VARCHAR(1000),
    "ip" INET,
    "userAgentHash" CHAR(64),
    "prevHash" CHAR(64),
    "rowHash" CHAR(64),
    "sealedAt" TIMESTAMPTZ(3),
    CONSTRAINT "admin_audit_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "admin_audit_seq_key" ON "admin_audit"("seq");
CREATE INDEX "admin_audit_actorUserId_occurredAt_idx" ON "admin_audit"("actorUserId", "occurredAt");
CREATE INDEX "admin_audit_targetType_targetId_idx" ON "admin_audit"("targetType", "targetId");
CREATE INDEX "admin_audit_actingHospitalId_occurredAt_idx" ON "admin_audit"("actingHospitalId", "occurredAt");
CREATE INDEX "admin_audit_unsealed_idx" ON "admin_audit"("seq") WHERE "sealedAt" IS NULL;

CREATE TABLE "ai_audit" (
    "id" UUID NOT NULL DEFAULT mv_uuidv7(),
    "seq" BIGSERIAL NOT NULL,
    "occurredAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "requestId" VARCHAR(64),
    "actorUserId" TEXT,
    "actorRole" VARCHAR(30) NOT NULL,
    "hospitalId" TEXT,
    "patientId" TEXT,
    "purpose" VARCHAR(40),
    "consentGrantId" UUID,
    "portal" VARCHAR(30) NOT NULL,
    "intent" VARCHAR(60),
    "providers" VARCHAR(60)[] NOT NULL DEFAULT ARRAY[]::VARCHAR(60)[],
    "residency" VARCHAR(10),
    "promptHash" CHAR(64),
    "responseHash" CHAR(64),
    "decision" "AiDecision" NOT NULL,
    "latencyMs" INTEGER,
    "costMicroInr" BIGINT,
    "prevHash" CHAR(64),
    "rowHash" CHAR(64),
    "sealedAt" TIMESTAMPTZ(3),
    CONSTRAINT "ai_audit_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ai_audit_numbers_chk" CHECK (("latencyMs" IS NULL OR "latencyMs" >= 0) AND ("costMicroInr" IS NULL OR "costMicroInr" >= 0))
);
CREATE UNIQUE INDEX "ai_audit_seq_key" ON "ai_audit"("seq");
CREATE INDEX "ai_audit_actorUserId_occurredAt_idx" ON "ai_audit"("actorUserId", "occurredAt");
CREATE INDEX "ai_audit_patientId_occurredAt_idx" ON "ai_audit"("patientId", "occurredAt");
CREATE INDEX "ai_audit_unsealed_idx" ON "ai_audit"("seq") WHERE "sealedAt" IS NULL;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['access_audit', 'admin_audit', 'ai_audit'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION mv_audit_guard()',
                   t || '_append_only', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION mv_audit_guard()',
                   t || '_no_truncate', t);
  END LOOP;
END $$;
