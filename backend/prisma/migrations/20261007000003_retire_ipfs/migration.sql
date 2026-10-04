-- Phase 6.1 (step 2 of 2): drop the public-gateway pointers (brief §3.2). Refuses to run
-- while any pointer exists without a matching export recorded by
-- `npm run legacy:export-ipfs -w backend` (see docs/runbooks/legacy-documents.md).
-- Records whose file was not re-linked into the encrypted store are flagged
-- legacyDocumentUnavailable: the UI shows "Original document is being migrated —
-- contact the clinic". Metadata (title, sha256, size, type) is kept.
DO $$
DECLARE
  present bigint;
BEGIN
  SELECT (SELECT count(*) FROM lab_reports WHERE "ipfsCid" IS NOT NULL OR "pinataUrl" IS NOT NULL)
       + (SELECT count(*) FROM medical_records)
    INTO present;
  IF present > 0 AND NOT EXISTS (
    SELECT 1 FROM legacy_exports WHERE name = 'ipfs' AND "rowCount" = present
  ) THEN
    RAISE EXCEPTION 'Legacy document pointers (% rows) are not exported: run `npm run legacy:export-ipfs -w backend`, then `prisma migrate resolve --rolled-back 20261007000003_retire_ipfs` and deploy again', present;
  END IF;
END $$;

UPDATE "lab_reports" r SET "legacyDocumentUnavailable" = true
WHERE (r."ipfsCid" IS NOT NULL OR r."pinataUrl" IS NOT NULL)
  AND NOT EXISTS (SELECT 1 FROM "clinical_documents" d WHERE d."labReportId" = r."id");
UPDATE "medical_records" SET "legacyDocumentUnavailable" = true WHERE "migratedDocumentId" IS NULL;

ALTER TABLE "lab_reports" DROP COLUMN "ipfsCid", DROP COLUMN "pinataUrl";
ALTER TABLE "medical_records" DROP COLUMN "cid", DROP COLUMN "url";
