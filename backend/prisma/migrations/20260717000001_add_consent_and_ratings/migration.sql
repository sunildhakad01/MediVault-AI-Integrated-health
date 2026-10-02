-- CreateEnum
CREATE TYPE "ConsentStatus" AS ENUM ('active', 'revoked');

-- CreateTable
CREATE TABLE "consents" (
    "id" TEXT NOT NULL,
    "patientId" TEXT NOT NULL,
    "grantedTo" TEXT NOT NULL,
    "grantedToType" TEXT NOT NULL DEFAULT 'doctor',
    "consentType" TEXT NOT NULL DEFAULT 'data_sharing',
    "status" "ConsentStatus" NOT NULL DEFAULT 'active',
    "grantedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "fabricTxId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "consents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ratings" (
    "id" TEXT NOT NULL,
    "patientId" TEXT NOT NULL,
    "doctorId" TEXT NOT NULL,
    "appointmentId" TEXT NOT NULL,
    "stars" INTEGER NOT NULL,
    "review" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ratings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "consents_patientId_grantedTo_consentType_key" ON "consents"("patientId", "grantedTo", "consentType");

-- CreateIndex
CREATE INDEX "consents_grantedTo_status_idx" ON "consents"("grantedTo", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ratings_appointmentId_key" ON "ratings"("appointmentId");

-- CreateIndex
CREATE INDEX "ratings_doctorId_idx" ON "ratings"("doctorId");

-- AddForeignKey
ALTER TABLE "consents" ADD CONSTRAINT "consents_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ratings" ADD CONSTRAINT "ratings_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ratings" ADD CONSTRAINT "ratings_doctorId_fkey" FOREIGN KEY ("doctorId") REFERENCES "doctors"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ratings" ADD CONSTRAINT "ratings_appointmentId_fkey" FOREIGN KEY ("appointmentId") REFERENCES "appointments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AlterTable: doctor rating aggregates
ALTER TABLE "doctors" ADD COLUMN "averageRating" DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE "doctors" ADD COLUMN "ratingCount" INTEGER NOT NULL DEFAULT 0;

-- AlterTable: online consultation support
ALTER TABLE "doctors" ADD COLUMN "offersOnlineConsult" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "appointments" ADD COLUMN "consultationType" TEXT NOT NULL DEFAULT 'in_person';

-- AlterTable: handwritten (e-pen) prescription capture
ALTER TABLE "prescriptions" ADD COLUMN "handwrittenCid" TEXT;
ALTER TABLE "prescriptions" ADD COLUMN "handwrittenUrl" TEXT;
