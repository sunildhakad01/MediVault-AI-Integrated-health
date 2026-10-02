-- Phase 2 · money as integer paise (B-23, DB-7). No Float column holds money.
-- Rupee values are converted with round(x * 100). GST rate is stored in basis
-- points (18 % = 1800). Invoices get a GST serial per hospital per Indian
-- financial year (April–March) from a row-locked counter.
--
-- rollback: add the Float columns back and fill them with paise / 100.0;
--   DROP TABLE "invoice_sequences"; DROP COLUMN "invoiceNumber", "financialYear".

-- doctors / invites -------------------------------------------------------------
ALTER TABLE "doctors" ADD COLUMN "consultationFeePaise" INTEGER NOT NULL DEFAULT 0;
UPDATE "doctors" SET "consultationFeePaise" = round(COALESCE("consultationFee", 0) * 100);
ALTER TABLE "doctors" DROP COLUMN "consultationFee";

ALTER TABLE "doctor_invites" ADD COLUMN "consultationFeePaise" INTEGER;
UPDATE "doctor_invites" SET "consultationFeePaise" = round("consultationFee" * 100) WHERE "consultationFee" IS NOT NULL;
ALTER TABLE "doctor_invites" DROP COLUMN "consultationFee";

-- invoices ----------------------------------------------------------------------
ALTER TABLE "invoices" ADD COLUMN "subtotalPaise" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "invoices" ADD COLUMN "gstAmountPaise" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "invoices" ADD COLUMN "totalPaise" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "invoices" ADD COLUMN "gstRateBp" INTEGER NOT NULL DEFAULT 1800;
UPDATE "invoices" SET
  "subtotalPaise"  = round(COALESCE("subtotal", 0) * 100),
  "gstAmountPaise" = round(COALESCE("gstAmount", 0) * 100),
  "totalPaise"     = round(COALESCE("totalAmount", 0) * 100),
  "gstRateBp"      = round(COALESCE("gstPercent", 18) * 100);
ALTER TABLE "invoices" DROP COLUMN "subtotal";
ALTER TABLE "invoices" DROP COLUMN "gstAmount";
ALTER TABLE "invoices" DROP COLUMN "totalAmount";
ALTER TABLE "invoices" DROP COLUMN "gstPercent";

ALTER TABLE "invoices" ADD COLUMN "financialYear" VARCHAR(7);
ALTER TABLE "invoices" ADD COLUMN "invoiceNumber" VARCHAR(40);

CREATE TABLE "invoice_sequences" (
    "hospitalId" TEXT NOT NULL,
    "financialYear" VARCHAR(7) NOT NULL,
    "nextValue" INTEGER NOT NULL DEFAULT 1,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "invoice_sequences_pkey" PRIMARY KEY ("hospitalId", "financialYear"),
    CONSTRAINT "invoice_sequences_nextValue_chk" CHECK ("nextValue" >= 1)
);
ALTER TABLE "invoice_sequences" ADD CONSTRAINT "invoice_sequences_hospitalId_fkey"
  FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- "2026-27" for 1 Apr 2026 … 31 Mar 2027, in the hospital's time zone.
CREATE OR REPLACE FUNCTION mv_financial_year(at timestamptz, tz text) RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN extract(month FROM at AT TIME ZONE tz) >= 4
    THEN extract(year FROM at AT TIME ZONE tz)::int || '-' || lpad(((extract(year FROM at AT TIME ZONE tz)::int + 1) % 100)::text, 2, '0')
    ELSE (extract(year FROM at AT TIME ZONE tz)::int - 1) || '-' || lpad((extract(year FROM at AT TIME ZONE tz)::int % 100)::text, 2, '0')
  END;
$$;

-- Allocates the next serial under a row lock; call inside the invoice-creating transaction.
CREATE OR REPLACE FUNCTION mv_next_invoice_number(p_hospital text, p_at timestamptz) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE fy text; n int; tz text;
BEGIN
  SELECT "timeZone" INTO tz FROM "hospitals" WHERE "id" = p_hospital;
  fy := mv_financial_year(p_at, COALESCE(tz, 'Asia/Kolkata'));
  INSERT INTO "invoice_sequences" ("hospitalId", "financialYear", "nextValue") VALUES (p_hospital, fy, 1)
  ON CONFLICT ("hospitalId", "financialYear") DO NOTHING;
  UPDATE "invoice_sequences" SET "nextValue" = "nextValue" + 1, "updatedAt" = CURRENT_TIMESTAMP
   WHERE "hospitalId" = p_hospital AND "financialYear" = fy
  RETURNING "nextValue" - 1 INTO n;
  RETURN 'INV/' || fy || '/' || lpad(n::text, 6, '0');
END $$;

-- Backfill existing invoices in creation order.
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT i."id", i."hospitalId", i."createdAt" FROM "invoices" i ORDER BY i."createdAt", i."id" LOOP
    UPDATE "invoices" SET "invoiceNumber" = mv_next_invoice_number(r."hospitalId", r."createdAt"),
                          "financialYear" = mv_financial_year(r."createdAt", 'Asia/Kolkata')
     WHERE "id" = r."id";
  END LOOP;
END $$;
ALTER TABLE "invoices" ALTER COLUMN "invoiceNumber" SET NOT NULL;
ALTER TABLE "invoices" ALTER COLUMN "financialYear" SET NOT NULL;
CREATE UNIQUE INDEX "invoices_hospitalId_invoiceNumber_key" ON "invoices"("hospitalId", "invoiceNumber");

-- claims / pharmacy -------------------------------------------------------------
ALTER TABLE "insurance_claims" ADD COLUMN "claimAmountPaise" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "insurance_claims" ADD COLUMN "approvedAmountPaise" INTEGER;
UPDATE "insurance_claims" SET "claimAmountPaise" = round("claimAmount" * 100),
                              "approvedAmountPaise" = round("approvedAmount" * 100);
ALTER TABLE "insurance_claims" DROP COLUMN "claimAmount";
ALTER TABLE "insurance_claims" DROP COLUMN "approvedAmount";

ALTER TABLE "pharmacy_items" ADD COLUMN "unitPricePaise" INTEGER NOT NULL DEFAULT 0;
UPDATE "pharmacy_items" SET "unitPricePaise" = round(COALESCE("unitPrice", 0) * 100);
ALTER TABLE "pharmacy_items" DROP COLUMN "unitPrice";
