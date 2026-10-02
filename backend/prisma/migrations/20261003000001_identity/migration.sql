-- Phase 3 · identity model (brief §3.3, §8.1; F-AUTH-3, B-07, DB-4).
-- - one Role enum (10 roles) replaces users.userType + the free-text users.role
-- - hospital_memberships: which hospitals an actor works at, and as what
-- - credentials: argon2id password (staff), PIN (patients), session PIN (staff
--   idle-lock unlock); 4-digit PIN holders must reset; pinSalt and the
--   registeredDevices JSON blob are replaced by rows (user_devices)
-- - user_invites: single-use, expiring, bound to email + hospital + role
-- - auth_sessions gains stage (MFA / OTP pending vs active), device and lock state
--
-- rollback: re-add "userType" (UserType) and "role" (text) and fill them from "role"
--   (super_admin/platform_admin → admin, staff roles → staff); DROP TABLE
--   "hospital_memberships", "user_devices", "user_invites"; DROP the added columns.

CREATE TYPE "Role" AS ENUM ('patient', 'doctor', 'nurse', 'receptionist', 'billing_staff', 'pharmacist',
  'lab_technician', 'hospital_admin', 'platform_admin', 'super_admin');
CREATE TYPE "SessionStage" AS ENUM ('ACTIVE', 'MFA_PENDING', 'OTP_PENDING', 'PASSWORD_SETUP');
CREATE TYPE "MembershipStatus" AS ENUM ('ACTIVE', 'SUSPENDED', 'ENDED');

-- 1. users.role ---------------------------------------------------------------------
ALTER TABLE "users" ADD COLUMN "role_new" "Role";
UPDATE "users" u SET "role_new" = CASE
    WHEN u."userType" = 'patient' THEN 'patient'::"Role"
    WHEN u."userType" = 'doctor' THEN 'doctor'::"Role"
    WHEN u."userType" = 'hospital_admin' THEN 'hospital_admin'::"Role"
    WHEN u."userType" = 'admin' AND lower(coalesce(u."role", '')) IN ('superadmin', 'super_admin') THEN 'super_admin'::"Role"
    WHEN u."userType" = 'admin' THEN 'platform_admin'::"Role"
    WHEN u."userType" = 'staff' THEN COALESCE(
      (SELECT s."role"::text::"Role" FROM "hospital_staff" s WHERE s."userId" = u."userId" ORDER BY s."createdAt" LIMIT 1),
      CASE WHEN u."role" IN ('nurse', 'receptionist', 'billing_staff', 'pharmacist', 'lab_technician') THEN u."role"::"Role" END)
  END;
INSERT INTO "data_quality_issues" ("migration","tableName","rowId","columnName","originalValue","issue")
SELECT '20261003000001_identity', 'users', "userId", 'userType', "userType"::text || '/' || coalesce("role", ''),
       'no role derivable; account deactivated pending admin review'
  FROM "users" WHERE "role_new" IS NULL;
UPDATE "users" SET "role_new" = 'receptionist', "isActive" = false WHERE "role_new" IS NULL;

ALTER TABLE "users" DROP COLUMN "role";
ALTER TABLE "users" DROP COLUMN "userType";
DROP TYPE "UserType";
ALTER TABLE "users" RENAME COLUMN "role_new" TO "role";
ALTER TABLE "users" ALTER COLUMN "role" SET NOT NULL;
ALTER TABLE "users" ALTER COLUMN "role" SET DEFAULT 'patient';
CREATE INDEX "users_role_idx" ON "users"("role");

ALTER TABLE "auth_sessions" ALTER COLUMN "role" TYPE "Role" USING "role"::"Role";

-- 2. credentials ---------------------------------------------------------------------
ALTER TABLE "users" ALTER COLUMN "pinHash" DROP NOT NULL;
ALTER TABLE "users" DROP CONSTRAINT "users_pinHash_chk";
ALTER TABLE "users" ADD CONSTRAINT "users_pinHash_chk" CHECK ("pinHash" IS NULL OR length("pinHash") BETWEEN 20 AND 255);
ALTER TABLE "users" ADD COLUMN "passwordHash" VARCHAR(255);
ALTER TABLE "users" ADD COLUMN "passwordChangedAt" TIMESTAMPTZ(3);
ALTER TABLE "users" ADD COLUMN "sessionPinHash" VARCHAR(255);
ALTER TABLE "users" ADD COLUMN "mustResetPin" BOOLEAN NOT NULL DEFAULT false;
UPDATE "users" SET "mustResetPin" = true WHERE "pinLength" = '4';
ALTER TABLE "users" DROP COLUMN "pinSalt";
-- Staff and admins authenticate with a password, patients with a PIN.
ALTER TABLE "users" ADD CONSTRAINT "users_credential_chk"
  CHECK ("role" <> 'patient' OR "passwordHash" IS NULL);

-- 3. memberships ---------------------------------------------------------------------
CREATE TABLE "hospital_memberships" (
    "id" UUID NOT NULL DEFAULT mv_uuidv7(),
    "userId" TEXT NOT NULL,
    "hospitalId" TEXT NOT NULL,
    "role" "Role" NOT NULL,
    "status" "MembershipStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMPTZ(3),
    CONSTRAINT "hospital_memberships_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "hospital_memberships_role_chk" CHECK ("role" NOT IN ('patient', 'platform_admin', 'super_admin'))
);
ALTER TABLE "hospital_memberships" ADD CONSTRAINT "hospital_memberships_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("userId") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "hospital_memberships" ADD CONSTRAINT "hospital_memberships_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE UNIQUE INDEX "hospital_memberships_userId_hospitalId_key" ON "hospital_memberships"("userId", "hospitalId");
CREATE INDEX "hospital_memberships_hospitalId_role_idx" ON "hospital_memberships"("hospitalId", "role");

INSERT INTO "hospital_memberships" ("userId", "hospitalId", "role")
SELECT h."adminUserId", h."id", 'hospital_admin' FROM "hospitals" h
  JOIN "users" u ON u."userId" = h."adminUserId"
ON CONFLICT DO NOTHING;
INSERT INTO "hospital_memberships" ("userId", "hospitalId", "role")
SELECT d."userId", d."hospitalId", 'doctor' FROM "doctors" d
 WHERE d."userId" IS NOT NULL AND d."hospitalId" IS NOT NULL
ON CONFLICT DO NOTHING;
INSERT INTO "hospital_memberships" ("userId", "hospitalId", "role", "status")
SELECT s."userId", s."hospitalId", s."role"::text::"Role", CASE WHEN s."isActive" THEN 'ACTIVE'::"MembershipStatus" ELSE 'ENDED'::"MembershipStatus" END
  FROM "hospital_staff" s WHERE s."userId" IS NOT NULL
ON CONFLICT DO NOTHING;
ALTER TABLE "users" DROP COLUMN "hospital";

-- 4. devices (replaces users.registeredDevices JSON) ------------------------------------
CREATE TABLE "user_devices" (
    "id" UUID NOT NULL DEFAULT mv_uuidv7(),
    "userId" TEXT NOT NULL,
    "deviceHash" CHAR(64) NOT NULL,
    "label" VARCHAR(200),
    "firstSeenAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "verifiedAt" TIMESTAMPTZ(3),
    "revokedAt" TIMESTAMPTZ(3),
    CONSTRAINT "user_devices_pkey" PRIMARY KEY ("id")
);
ALTER TABLE "user_devices" ADD CONSTRAINT "user_devices_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("userId") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE UNIQUE INDEX "user_devices_userId_deviceHash_key" ON "user_devices"("userId", "deviceHash");
ALTER TABLE "users" DROP COLUMN "registeredDevices";

-- 5. invites -----------------------------------------------------------------------------
CREATE TABLE "user_invites" (
    "id" UUID NOT NULL DEFAULT mv_uuidv7(),
    "tokenHash" CHAR(64) NOT NULL,
    "email" VARCHAR(254) NOT NULL,
    "hospitalId" TEXT,
    "role" "Role" NOT NULL,
    "invitedBy" TEXT NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "acceptedAt" TIMESTAMPTZ(3),
    "acceptedUserId" TEXT,
    "revokedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "user_invites_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "user_invites_role_chk" CHECK ("role" <> 'patient'),
    CONSTRAINT "user_invites_scope_chk" CHECK (("role" IN ('platform_admin', 'super_admin')) = ("hospitalId" IS NULL)),
    CONSTRAINT "user_invites_expiry_chk" CHECK ("expiresAt" <= "createdAt" + interval '72 hours')
);
ALTER TABLE "user_invites" ADD CONSTRAINT "user_invites_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "user_invites" ADD CONSTRAINT "user_invites_invitedBy_fkey" FOREIGN KEY ("invitedBy") REFERENCES "users"("userId") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE UNIQUE INDEX "user_invites_tokenHash_key" ON "user_invites"("tokenHash");
CREATE INDEX "user_invites_email_idx" ON "user_invites"("email");

-- 6. sessions ----------------------------------------------------------------------------
ALTER TABLE "auth_sessions" ADD COLUMN "stage" "SessionStage" NOT NULL DEFAULT 'ACTIVE';
ALTER TABLE "auth_sessions" ADD COLUMN "deviceId" UUID;
ALTER TABLE "auth_sessions" ADD COLUMN "mfaVerifiedAt" TIMESTAMPTZ(3);
ALTER TABLE "auth_sessions" ADD COLUMN "unlockedAt" TIMESTAMPTZ(3);
ALTER TABLE "auth_sessions" ADD CONSTRAINT "auth_sessions_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "user_devices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "auth_sessions_deviceId_idx" ON "auth_sessions"("deviceId");

-- 7. privileges for the new tables ----------------------------------------------------------
ALTER TABLE "hospital_memberships" OWNER TO mv_owner;
ALTER TABLE "user_devices" OWNER TO mv_owner;
ALTER TABLE "user_invites" OWNER TO mv_owner;
GRANT SELECT, INSERT, UPDATE ON "hospital_memberships", "user_devices", "user_invites" TO mv_app;
GRANT SELECT ON "hospital_memberships" TO mv_readonly_reporting;
