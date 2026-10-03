-- Phase 5 · API correctness (brief §6 Phase 5.7, 5.12).
-- 1. lab_tests: each hospital's own orderable test catalogue (codes and prices are
--    entered by the hospital; none are seeded). Deactivated, never deleted.
-- 2. pharmacy_stock_movements: append-only stock ledger. Every change to
--    pharmacy_items.quantity is one row; controlled substances require patient,
--    prescriber, dispenser and witness on every dispense (B-32).
-- 3. payment_webhook_events: gateway webhook ids, so a redelivered webhook is a no-op.
--
-- rollback: DROP TABLE "payment_webhook_events", "pharmacy_stock_movements", "lab_tests";
--   ALTER TABLE "pharmacy_items" DROP COLUMN "controlled"; DROP TYPE "StockMovementKind";

CREATE TABLE "lab_tests" (
    "id" UUID NOT NULL DEFAULT mv_uuidv7(),
    "hospitalId" TEXT NOT NULL,
    "code" VARCHAR(32) NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "pricePaise" INTEGER NOT NULL,
    "turnaroundHours" INTEGER NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    CONSTRAINT "lab_tests_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "lab_tests_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "lab_tests_price_chk" CHECK ("pricePaise" BETWEEN 0 AND 100000000),
    CONSTRAINT "lab_tests_tat_chk" CHECK ("turnaroundHours" BETWEEN 1 AND 2160)
);
CREATE UNIQUE INDEX "lab_tests_hospitalId_code_key" ON "lab_tests"("hospitalId", "code");
CREATE INDEX "lab_tests_hospitalId_active_idx" ON "lab_tests"("hospitalId", "active");

CREATE TYPE "StockMovementKind" AS ENUM ('receive', 'dispense', 'adjust', 'expire', 'return');

ALTER TABLE "pharmacy_items" ADD COLUMN "controlled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "pharmacy_items" ADD CONSTRAINT "pharmacy_items_quantity_chk" CHECK ("quantity" >= 0) NOT VALID;

CREATE TABLE "pharmacy_stock_movements" (
    "id" UUID NOT NULL DEFAULT mv_uuidv7(),
    "hospitalId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "kind" "StockMovementKind" NOT NULL,
    "quantityDelta" INTEGER NOT NULL,
    "balanceAfter" INTEGER NOT NULL,
    "reason" VARCHAR(500),
    "patientId" TEXT,
    "prescriptionId" TEXT,
    "prescriberDoctorId" TEXT,
    "dispensedBy" TEXT NOT NULL,
    "witnessedBy" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "pharmacy_stock_movements_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "pharmacy_stock_movements_item_fkey" FOREIGN KEY ("itemId") REFERENCES "pharmacy_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "pharmacy_stock_movements_hospital_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "pharmacy_stock_movements_patient_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "pharmacy_stock_movements_delta_chk" CHECK ("quantityDelta" <> 0 AND "balanceAfter" >= 0),
    CONSTRAINT "pharmacy_stock_movements_witness_chk" CHECK ("witnessedBy" IS NULL OR "witnessedBy" <> "dispensedBy")
);
CREATE INDEX "pharmacy_stock_movements_item_idx" ON "pharmacy_stock_movements"("itemId", "createdAt");
CREATE INDEX "pharmacy_stock_movements_hospital_idx" ON "pharmacy_stock_movements"("hospitalId", "createdAt");
CREATE INDEX "pharmacy_stock_movements_patient_idx" ON "pharmacy_stock_movements"("patientId");

-- The ledger is append-only.
CREATE OR REPLACE FUNCTION mv_stock_ledger_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'pharmacy_stock_movements is append-only';
END $$;
CREATE TRIGGER "pharmacy_stock_movements_immutable" BEFORE UPDATE OR DELETE ON "pharmacy_stock_movements"
  FOR EACH ROW EXECUTE FUNCTION mv_stock_ledger_immutable();

CREATE TABLE "payment_webhook_events" (
    "id" UUID NOT NULL DEFAULT mv_uuidv7(),
    "provider" VARCHAR(40) NOT NULL,
    "eventId" VARCHAR(200) NOT NULL,
    "event" VARCHAR(100) NOT NULL,
    "payloadHash" CHAR(64) NOT NULL,
    "invoiceId" TEXT,
    "receivedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedAt" TIMESTAMPTZ(3),
    CONSTRAINT "payment_webhook_events_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "payment_webhook_events_provider_eventId_key" ON "payment_webhook_events"("provider", "eventId");

-- Tenancy (same shape as 20261002000014_row_level_security).
ALTER TABLE "lab_tests" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "lab_tests" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "lab_tests"
  USING (mv_bypass() OR "hospitalId" = mv_ctx('hospital_id'))
  WITH CHECK (mv_bypass() OR "hospitalId" = mv_ctx('hospital_id'));

ALTER TABLE "pharmacy_stock_movements" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "pharmacy_stock_movements" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "pharmacy_stock_movements"
  USING (mv_bypass() OR "hospitalId" = mv_ctx('hospital_id'))
  WITH CHECK (mv_bypass() OR "hospitalId" = mv_ctx('hospital_id'));

-- Webhooks arrive without a session: only the SECURITY DEFINER webhook function
-- (20261005000002_payment_webhook) touches payment_webhook_events.
GRANT SELECT, INSERT, UPDATE ON "lab_tests", "pharmacy_stock_movements" TO mv_app;
REVOKE ALL ON "payment_webhook_events" FROM mv_app;
GRANT SELECT, INSERT, UPDATE ON "payment_webhook_events" TO mv_definer;
