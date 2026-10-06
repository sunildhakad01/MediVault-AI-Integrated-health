-- Phase 9.5: generated clinical documents (brief §6 Phase 9 "Documents"). A PDF rendered by
-- the worker from a signed encounter version or an issued prescription is stored encrypted
-- (file store) as a GENERATED clinical document that names what it was rendered from.
-- One document per kind, source and source version: re-delivery of the render event is a
-- no-op, and an amendment renders a new document while the old one stays.
-- rollback: DROP INDEX "clinical_documents_generated_key";
--           ALTER TABLE "clinical_documents" DROP CONSTRAINT "clinical_documents_generated_chk",
--             DROP COLUMN "generatedKind", DROP COLUMN "sourceType", DROP COLUMN "sourceId",
--             DROP COLUMN "sourceVersion", DROP COLUMN "renderHash";
ALTER TABLE "clinical_documents"
  ADD COLUMN "generatedKind" VARCHAR(40),
  ADD COLUMN "sourceType" VARCHAR(30),
  ADD COLUMN "sourceId" TEXT,
  ADD COLUMN "sourceVersion" INTEGER,
  -- SHA-256 of the canonical render input; its prefix is printed in the footer.
  ADD COLUMN "renderHash" CHAR(64),
  ADD CONSTRAINT "clinical_documents_generated_chk" CHECK (
    ("source" = 'GENERATED') = ("generatedKind" IS NOT NULL AND "sourceType" IS NOT NULL AND "sourceId" IS NOT NULL
                                AND "sourceVersion" IS NOT NULL AND "renderHash" IS NOT NULL));
CREATE UNIQUE INDEX "clinical_documents_generated_key"
  ON "clinical_documents" ("generatedKind", "sourceId", "sourceVersion");
