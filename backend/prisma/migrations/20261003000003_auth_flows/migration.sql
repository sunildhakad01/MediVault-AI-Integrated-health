-- Phase 3: auth flow bookkeeping.

-- A verified OTP yields a one-time ticket (registration, PIN/password reset);
-- redeemedAt makes the ticket single-use.
ALTER TABLE "otp_logs" ADD COLUMN "redeemedAt" TIMESTAMPTZ(3);

-- Invites created by a hospital application have no inviting user: the
-- hospital_admin role only becomes effective once a platform admin approves
-- the hospital (see DECISIONS.md D-024).
ALTER TABLE "user_invites" ALTER COLUMN "invitedBy" DROP NOT NULL;
ALTER TABLE "user_invites" ADD COLUMN "source" VARCHAR(32) NOT NULL DEFAULT 'admin';
ALTER TABLE "user_invites" ADD CONSTRAINT "user_invites_source_check"
  CHECK ("source" IN ('admin', 'hospital_application'));
ALTER TABLE "user_invites" ADD CONSTRAINT "user_invites_inviter_check"
  CHECK (("source" = 'admin') = ("invitedBy" IS NOT NULL));
-- Display name carried from the invite into the account.
ALTER TABLE "user_invites" ADD COLUMN "fullName" VARCHAR(200);
