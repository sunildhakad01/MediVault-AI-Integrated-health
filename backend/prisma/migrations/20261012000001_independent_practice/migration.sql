-- Phase 10 (task 10.P): independent (solo) practice registration (decision 2026-10-06).
-- A doctor who practises on their own applies with their practice details; the practice is a
-- tenant like a hospital (kind INDEPENDENT_PRACTICE) owned by that doctor, pending until a
-- platform administrator approves it. Many single-doctor clinics hold no establishment
-- registration, so the registration number becomes optional (it stays unique when given).
-- rollback: ALTER TABLE "hospitals" DROP CONSTRAINT "hospitals_kind_owner_chk", DROP COLUMN "ownerDoctorId",
--           DROP COLUMN "kind"; DROP TYPE "HospitalKind";
--           ALTER TABLE "hospitals" ALTER COLUMN "registrationNumber" SET NOT NULL (only if no NULLs exist)

CREATE TYPE "HospitalKind" AS ENUM ('HOSPITAL', 'INDEPENDENT_PRACTICE');

ALTER TABLE "hospitals" ADD COLUMN "kind" "HospitalKind" NOT NULL DEFAULT 'HOSPITAL';
ALTER TABLE "hospitals" ADD COLUMN "ownerDoctorId" TEXT;
ALTER TABLE "hospitals" ALTER COLUMN "registrationNumber" DROP NOT NULL;

CREATE UNIQUE INDEX "hospitals_ownerDoctorId_key" ON "hospitals"("ownerDoctorId");
ALTER TABLE "hospitals" ADD CONSTRAINT "hospitals_ownerDoctorId_fkey" FOREIGN KEY ("ownerDoctorId") REFERENCES "doctors"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- A practice always has its owning doctor; a hospital never does.
ALTER TABLE "hospitals" ADD CONSTRAINT "hospitals_kind_owner_chk"
  CHECK (("kind" = 'INDEPENDENT_PRACTICE') = ("ownerDoctorId" IS NOT NULL));
