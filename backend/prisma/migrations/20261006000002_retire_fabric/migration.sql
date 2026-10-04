-- Retire Hyperledger Fabric (brief §3.2, Phase 6.5). The hash-chained audit tables are
-- the tamper-evidence mechanism now. Nothing here may run before the data is exported:
-- if any queue row, anchor id or Fabric identity exists, a matching legacy_exports row
-- (written by `npm run legacy:export-fabric -w backend`) must record the same count.
-- See docs/runbooks/fabric-retirement.md.
DO $$
DECLARE
  present bigint;
BEGIN
  SELECT (SELECT count(*) FROM fabric_pending_queue)
       + (SELECT count(*) FROM appointments       WHERE "fabricTxId" IS NOT NULL)
       + (SELECT count(*) FROM consents           WHERE "fabricTxId" IS NOT NULL)
       + (SELECT count(*) FROM consultation_notes WHERE "fabricTxId" IS NOT NULL)
       + (SELECT count(*) FROM doctors            WHERE "fabricTxId" IS NOT NULL)
       + (SELECT count(*) FROM lab_reports        WHERE "fabricTxId" IS NOT NULL)
       + (SELECT count(*) FROM medical_records    WHERE "fabricTxId" IS NOT NULL)
       + (SELECT count(*) FROM prescriptions      WHERE "fabricTxId" IS NOT NULL)
       + (SELECT count(*) FROM users WHERE "fabricUserId" IS NOT NULL OR "fabricMSPID" IS NOT NULL OR "fabricCertPath" IS NOT NULL)
    INTO present;
  IF present > 0 AND NOT EXISTS (
    SELECT 1 FROM legacy_exports WHERE name = 'fabric' AND "rowCount" = present
  ) THEN
    RAISE EXCEPTION 'Fabric data (% rows) is not exported: run `npm run legacy:export-fabric -w backend`, then `prisma migrate resolve --rolled-back 20261006000002_retire_fabric` and deploy again', present;
  END IF;
END $$;

DROP TABLE "fabric_pending_queue";
DROP TYPE "FabricQueueStatus";

ALTER TABLE "appointments"       DROP COLUMN "fabricTxId";
ALTER TABLE "consents"           DROP COLUMN "fabricTxId";
ALTER TABLE "consultation_notes" DROP COLUMN "fabricTxId";
ALTER TABLE "doctors"            DROP COLUMN "fabricTxId";
ALTER TABLE "lab_reports"        DROP COLUMN "fabricTxId";
ALTER TABLE "medical_records"    DROP COLUMN "fabricTxId";
ALTER TABLE "prescriptions"      DROP COLUMN "fabricTxId";
ALTER TABLE "users" DROP COLUMN "fabricCertPath", DROP COLUMN "fabricMSPID", DROP COLUMN "fabricUserId";
