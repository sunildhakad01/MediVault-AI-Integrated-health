-- Phase 2 · platform tables used by Phases 3–9 (brief §6 Phase 2.2 last bullet).
-- Created now so tenancy, roles, RLS and backups cover them from day one.
--
-- rollback: DROP TABLE for every table below (they are empty at creation) and the
--   enum types created here; DROP FUNCTION mv_consent_grant_guard(), mv_append_only_guard().

CREATE TYPE "ConsentCategory" AS ENUM ('DEMOGRAPHICS', 'ENCOUNTERS', 'DIAGNOSES', 'PRESCRIPTIONS', 'LAB', 'IMAGING',
  'DOCUMENTS', 'CLINICAL_PHOTOS', 'NUTRITION', 'DERMATOLOGY', 'DENTAL', 'PHYSIOTHERAPY', 'PSYCHOLOGY_SUMMARY',
  'PSYCHOTHERAPY_NOTES', 'BILLING');
CREATE TYPE "ConsentPurpose" AS ENUM ('TREATMENT', 'CARE_COORDINATION', 'BILLING', 'PATIENT_REQUESTED_SHARE');
CREATE TYPE "ConsentEventType" AS ENUM ('GRANTED', 'NARROWED', 'EXTENDED', 'REVOKED', 'EXPIRED');
CREATE TYPE "MfaFactorType" AS ENUM ('TOTP');
CREATE TYPE "BreakGlassReason" AS ENUM ('EMERGENCY_TREATMENT', 'PATIENT_UNCONSCIOUS', 'IMMINENT_RISK_TO_LIFE', 'OTHER');
CREATE TYPE "BreakGlassReview" AS ENUM ('JUSTIFIED', 'NOT_JUSTIFIED', 'ESCALATED');
CREATE TYPE "FileScanStatus" AS ENUM ('PENDING', 'CLEAN', 'INFECTED', 'FAILED');
CREATE TYPE "TerminologySystem" AS ENUM ('SNOMED', 'ICD10', 'LOINC', 'ATC', 'LOCAL');
CREATE TYPE "InstrumentLicence" AS ENUM ('FREE', 'PERMISSION_REQUIRED', 'LICENSED', 'RESTRICTED');

-- Generic append-only guard (no UPDATE / DELETE / TRUNCATE).
CREATE OR REPLACE FUNCTION mv_append_only_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only: % is not allowed', TG_TABLE_NAME, TG_OP USING ERRCODE = 'insufficient_privilege';
END $$;

-- Sessions and MFA (Phase 3) -------------------------------------------------------------
CREATE TABLE "auth_sessions" (
    "id" UUID NOT NULL DEFAULT mv_uuidv7(),
    "tokenHash" CHAR(64) NOT NULL,
    "userId" TEXT NOT NULL,
    "role" VARCHAR(30) NOT NULL,
    "activeHospitalId" TEXT,
    "ip" INET,
    "userAgentHash" CHAR(64),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "idleExpiresAt" TIMESTAMPTZ(3) NOT NULL,
    "absoluteExpiresAt" TIMESTAMPTZ(3) NOT NULL,
    "stepUpAt" TIMESTAMPTZ(3),
    "revokedAt" TIMESTAMPTZ(3),
    "revokedReason" VARCHAR(100),
    CONSTRAINT "auth_sessions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "auth_sessions_expiry_chk" CHECK ("idleExpiresAt" <= "absoluteExpiresAt")
);
CREATE UNIQUE INDEX "auth_sessions_tokenHash_key" ON "auth_sessions"("tokenHash");
CREATE INDEX "auth_sessions_userId_idx" ON "auth_sessions"("userId");
ALTER TABLE "auth_sessions" ADD CONSTRAINT "auth_sessions_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("userId") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "auth_sessions" ADD CONSTRAINT "auth_sessions_activeHospitalId_fkey" FOREIGN KEY ("activeHospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "mfa_factors" (
    "id" UUID NOT NULL DEFAULT mv_uuidv7(),
    "userId" TEXT NOT NULL,
    "type" "MfaFactorType" NOT NULL DEFAULT 'TOTP',
    "secretCiphertext" BYTEA NOT NULL,
    "keyId" VARCHAR(32) NOT NULL,
    "lastUsedStep" BIGINT,
    "confirmedAt" TIMESTAMPTZ(3),
    "disabledAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "mfa_factors_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "mfa_factors_userId_idx" ON "mfa_factors"("userId");
CREATE UNIQUE INDEX "mfa_factors_active_key" ON "mfa_factors"("userId", "type") WHERE "disabledAt" IS NULL;
ALTER TABLE "mfa_factors" ADD CONSTRAINT "mfa_factors_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("userId") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "recovery_codes" (
    "id" UUID NOT NULL DEFAULT mv_uuidv7(),
    "userId" TEXT NOT NULL,
    "codeHash" VARCHAR(255) NOT NULL,
    "usedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "recovery_codes_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "recovery_codes_userId_idx" ON "recovery_codes"("userId");
ALTER TABLE "recovery_codes" ADD CONSTRAINT "recovery_codes_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("userId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Idempotency + outbox (Phase 5) -----------------------------------------------------------
CREATE TABLE "idempotency_keys" (
    "id" UUID NOT NULL DEFAULT mv_uuidv7(),
    "actorUserId" TEXT NOT NULL,
    "route" VARCHAR(200) NOT NULL,
    "key" VARCHAR(128) NOT NULL,
    "requestHash" CHAR(64) NOT NULL,
    "responseStatus" INTEGER,
    "responseBody" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "idempotency_keys_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "idempotency_keys_actorUserId_route_key_key" ON "idempotency_keys"("actorUserId", "route", "key");
CREATE INDEX "idempotency_keys_expiresAt_idx" ON "idempotency_keys"("expiresAt");

CREATE TABLE "outbox_events" (
    "id" UUID NOT NULL DEFAULT mv_uuidv7(),
    "seq" BIGSERIAL NOT NULL,
    "topic" VARCHAR(100) NOT NULL,
    "payload" JSONB NOT NULL,
    "hospitalId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "availableAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" VARCHAR(2000),
    "processedAt" TIMESTAMPTZ(3),
    CONSTRAINT "outbox_events_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "outbox_events_seq_key" ON "outbox_events"("seq");
CREATE INDEX "outbox_events_pending_idx" ON "outbox_events"("availableAt") WHERE "processedAt" IS NULL;

-- Consent (Phase 4) -------------------------------------------------------------------------
CREATE TABLE "consent_grants" (
    "id" UUID NOT NULL DEFAULT mv_uuidv7(),
    "patientId" TEXT NOT NULL,
    "granteeUserId" TEXT,
    "granteeHospitalId" TEXT,
    "categories" "ConsentCategory"[] NOT NULL,
    "purpose" "ConsentPurpose" NOT NULL,
    "validFrom" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "validUntil" TIMESTAMPTZ(3),
    "sourceAppointmentId" TEXT,
    "grantedBy" TEXT NOT NULL,
    "grantedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMPTZ(3),
    "revokedBy" TEXT,
    "revokeReason" VARCHAR(500),
    CONSTRAINT "consent_grants_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "consent_grants_grantee_chk" CHECK ("granteeUserId" IS NOT NULL OR "granteeHospitalId" IS NOT NULL),
    CONSTRAINT "consent_grants_window_chk" CHECK ("validUntil" IS NULL OR "validUntil" > "validFrom"),
    CONSTRAINT "consent_grants_categories_chk" CHECK (cardinality("categories") > 0),
    CONSTRAINT "consent_grants_revoke_chk" CHECK (("revokedAt" IS NULL) = ("revokedBy" IS NULL))
);
ALTER TABLE "consent_grants" ADD CONSTRAINT "consent_grants_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "consent_grants" ADD CONSTRAINT "consent_grants_granteeUserId_fkey" FOREIGN KEY ("granteeUserId") REFERENCES "users"("userId") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "consent_grants" ADD CONSTRAINT "consent_grants_granteeHospitalId_fkey" FOREIGN KEY ("granteeHospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "consent_grants" ADD CONSTRAINT "consent_grants_sourceAppointmentId_fkey" FOREIGN KEY ("sourceAppointmentId") REFERENCES "appointments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "consent_grants_patientId_idx" ON "consent_grants"("patientId");
CREATE INDEX "consent_grants_granteeUserId_patientId_idx" ON "consent_grants"("granteeUserId", "patientId");
CREATE INDEX "consent_grants_granteeHospitalId_idx" ON "consent_grants"("granteeHospitalId");
CREATE INDEX "consent_grants_sourceAppointmentId_idx" ON "consent_grants"("sourceAppointmentId");

-- History is append-only: a grant is never edited except to record its revocation once (B-39).
CREATE OR REPLACE FUNCTION mv_consent_grant_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'UPDATE' THEN
    RAISE EXCEPTION 'consent_grants: % is not allowed', TG_OP USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD."revokedAt" IS NOT NULL OR NEW."revokedAt" IS NULL
     OR (to_jsonb(NEW) - 'revokedAt' - 'revokedBy' - 'revokeReason') <> (to_jsonb(OLD) - 'revokedAt' - 'revokedBy' - 'revokeReason') THEN
    RAISE EXCEPTION 'consent_grants: only a single revocation may be recorded; re-grant creates a new row'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "consent_grants_guard" BEFORE UPDATE OR DELETE ON "consent_grants"
  FOR EACH ROW EXECUTE FUNCTION mv_consent_grant_guard();
CREATE TRIGGER "consent_grants_no_truncate" BEFORE TRUNCATE ON "consent_grants"
  FOR EACH STATEMENT EXECUTE FUNCTION mv_append_only_guard();

CREATE TABLE "consent_events" (
    "id" UUID NOT NULL DEFAULT mv_uuidv7(),
    "grantId" UUID NOT NULL,
    "patientId" TEXT NOT NULL,
    "type" "ConsentEventType" NOT NULL,
    "actorUserId" TEXT NOT NULL,
    "details" JSONB,
    "occurredAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "consent_events_pkey" PRIMARY KEY ("id")
);
ALTER TABLE "consent_events" ADD CONSTRAINT "consent_events_grantId_fkey" FOREIGN KEY ("grantId") REFERENCES "consent_grants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "consent_events" ADD CONSTRAINT "consent_events_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "consent_events_grantId_idx" ON "consent_events"("grantId");
CREATE INDEX "consent_events_patientId_occurredAt_idx" ON "consent_events"("patientId", "occurredAt");
CREATE TRIGGER "consent_events_append_only" BEFORE UPDATE OR DELETE ON "consent_events"
  FOR EACH ROW EXECUTE FUNCTION mv_append_only_guard();
CREATE TRIGGER "consent_events_no_truncate" BEFORE TRUNCATE ON "consent_events"
  FOR EACH STATEMENT EXECUTE FUNCTION mv_append_only_guard();

CREATE TABLE "break_glass_sessions" (
    "id" UUID NOT NULL DEFAULT mv_uuidv7(),
    "hospitalId" TEXT NOT NULL,
    "actorUserId" TEXT NOT NULL,
    "patientId" TEXT NOT NULL,
    "reasonCode" "BreakGlassReason" NOT NULL,
    "reasonText" VARCHAR(2000) NOT NULL,
    "startedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "endedAt" TIMESTAMPTZ(3),
    "reviewDueAt" TIMESTAMPTZ(3) NOT NULL,
    "reviewedBy" TEXT,
    "reviewedAt" TIMESTAMPTZ(3),
    "reviewOutcome" "BreakGlassReview",
    "reviewNotes" VARCHAR(2000),
    CONSTRAINT "break_glass_sessions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "break_glass_sessions_reason_chk" CHECK (length(btrim("reasonText")) >= 20),
    CONSTRAINT "break_glass_sessions_expiry_chk" CHECK ("expiresAt" > "startedAt" AND "expiresAt" <= "startedAt" + interval '60 minutes'),
    CONSTRAINT "break_glass_sessions_review_chk" CHECK (("reviewedAt" IS NULL) = ("reviewOutcome" IS NULL))
);
ALTER TABLE "break_glass_sessions" ADD CONSTRAINT "break_glass_sessions_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "break_glass_sessions" ADD CONSTRAINT "break_glass_sessions_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES "users"("userId") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "break_glass_sessions" ADD CONSTRAINT "break_glass_sessions_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "break_glass_sessions_hospitalId_reviewDueAt_idx" ON "break_glass_sessions"("hospitalId", "reviewDueAt");
CREATE INDEX "break_glass_sessions_actorUserId_idx" ON "break_glass_sessions"("actorUserId");
CREATE INDEX "break_glass_sessions_patientId_idx" ON "break_glass_sessions"("patientId");

-- Encrypted file store (Phase 6) ---------------------------------------------------------------
CREATE TABLE "file_objects" (
    "id" UUID NOT NULL DEFAULT mv_uuidv7(),
    "publicId" VARCHAR(32) NOT NULL,
    "hospitalId" TEXT,
    "patientId" TEXT,
    "filename" VARCHAR(255) NOT NULL,
    "mimeType" VARCHAR(100) NOT NULL,
    "sizeBytes" BIGINT NOT NULL,
    "sha256" CHAR(64) NOT NULL,
    "chunkCount" INTEGER NOT NULL,
    "dekCiphertext" BYTEA NOT NULL,
    "kekId" VARCHAR(32) NOT NULL,
    "scanStatus" "FileScanStatus" NOT NULL DEFAULT 'PENDING',
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deletedAt" TIMESTAMPTZ(3),
    "deletedBy" TEXT,
    "deleteReason" VARCHAR(500),
    CONSTRAINT "file_objects_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "file_objects_size_chk" CHECK ("sizeBytes" >= 0 AND "chunkCount" >= 0)
);
CREATE UNIQUE INDEX "file_objects_publicId_key" ON "file_objects"("publicId");
CREATE INDEX "file_objects_patientId_idx" ON "file_objects"("patientId");
CREATE INDEX "file_objects_hospitalId_idx" ON "file_objects"("hospitalId");
ALTER TABLE "file_objects" ADD CONSTRAINT "file_objects_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "file_objects" ADD CONSTRAINT "file_objects_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "file_chunks" (
    "fileId" UUID NOT NULL,
    "chunkNo" INTEGER NOT NULL,
    "iv" BYTEA NOT NULL,
    "authTag" BYTEA NOT NULL,
    "data" BYTEA NOT NULL,
    CONSTRAINT "file_chunks_pkey" PRIMARY KEY ("fileId", "chunkNo"),
    CONSTRAINT "file_chunks_size_chk" CHECK (length("data") <= 1048576 + 16 AND "chunkNo" >= 0)
);
ALTER TABLE "file_chunks" ADD CONSTRAINT "file_chunks_fileId_fkey" FOREIGN KEY ("fileId") REFERENCES "file_objects"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Terminology + instruments (Phase 9) -----------------------------------------------------------
CREATE TABLE "terminology_concepts" (
    "system" "TerminologySystem" NOT NULL,
    "code" VARCHAR(64) NOT NULL,
    "version" VARCHAR(40) NOT NULL,
    "display" VARCHAR(500) NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    CONSTRAINT "terminology_concepts_pkey" PRIMARY KEY ("system", "code", "version")
);
CREATE INDEX "terminology_concepts_display_idx" ON "terminology_concepts" USING GIN ("display" gin_trgm_ops);

CREATE TABLE "terminology_value_sets" (
    "id" UUID NOT NULL DEFAULT mv_uuidv7(),
    "name" VARCHAR(100) NOT NULL,
    "version" VARCHAR(40) NOT NULL,
    "description" VARCHAR(1000),
    CONSTRAINT "terminology_value_sets_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "terminology_value_sets_name_version_key" ON "terminology_value_sets"("name", "version");

CREATE TABLE "terminology_value_set_members" (
    "valueSetId" UUID NOT NULL,
    "system" "TerminologySystem" NOT NULL,
    "code" VARCHAR(64) NOT NULL,
    CONSTRAINT "terminology_value_set_members_pkey" PRIMARY KEY ("valueSetId", "system", "code")
);
ALTER TABLE "terminology_value_set_members" ADD CONSTRAINT "terminology_value_set_members_valueSetId_fkey" FOREIGN KEY ("valueSetId") REFERENCES "terminology_value_sets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "terminology_mappings" (
    "id" UUID NOT NULL DEFAULT mv_uuidv7(),
    "fromSystem" "TerminologySystem" NOT NULL,
    "fromCode" VARCHAR(64) NOT NULL,
    "toSystem" "TerminologySystem" NOT NULL,
    "toCode" VARCHAR(64) NOT NULL,
    "mapType" VARCHAR(40) NOT NULL,
    "version" VARCHAR(40) NOT NULL,
    CONSTRAINT "terminology_mappings_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "terminology_mappings_from_to_version_key" ON "terminology_mappings"("fromSystem", "fromCode", "toSystem", "toCode", "version");

CREATE TABLE "instrument_registry" (
    "id" VARCHAR(40) NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "version" VARCHAR(40) NOT NULL,
    "licenceStatus" "InstrumentLicence" NOT NULL,
    "permittedUse" VARCHAR(1000),
    "source" VARCHAR(1000) NOT NULL,
    "attributionText" VARCHAR(2000),
    "customerLicenceRef" VARCHAR(200),
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "implementationStatus" VARCHAR(40) NOT NULL DEFAULT 'NOT_IMPLEMENTED',
    "reviewedBy" TEXT,
    "reviewedAt" TIMESTAMPTZ(3),
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "instrument_registry_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "instrument_registry_enable_chk"
      CHECK (NOT "enabled" OR "licenceStatus" = 'FREE' OR "customerLicenceRef" IS NOT NULL)
);
