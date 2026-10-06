-- Phase 10 (task 10.P): invitations created by an independent-practice application carry
-- their own source, like hospital applications (no inviting user).
-- rollback: restore the check from 20261003000003_auth_flows (only if no such rows exist)

ALTER TABLE "user_invites" DROP CONSTRAINT "user_invites_source_check";
ALTER TABLE "user_invites" ADD CONSTRAINT "user_invites_source_check"
  CHECK ("source" IN ('admin', 'hospital_application', 'practice_application'));
