-- Phase 4 · platform administrators read the admin-audit rows of platform-level
-- actions (no acting hospital). app.role is set by the API from the session row.
-- Hospital rows stay visible only to that hospital; access_audit is unchanged
-- (platform admins have no access to who-read-which-patient).
--
-- rollback: DROP POLICY "audit_read_platform" ON "admin_audit";

CREATE POLICY "audit_read_platform" ON "admin_audit" FOR SELECT
  USING ("actingHospitalId" IS NULL AND mv_ctx('role') IN ('platform_admin', 'super_admin'));
