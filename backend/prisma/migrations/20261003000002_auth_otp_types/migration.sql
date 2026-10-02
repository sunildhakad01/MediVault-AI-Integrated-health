-- Phase 3: OTP purposes for new-device sign-in and staff password reset.
ALTER TYPE "OtpType" ADD VALUE IF NOT EXISTS 'new_device';
ALTER TYPE "OtpType" ADD VALUE IF NOT EXISTS 'password_reset';
