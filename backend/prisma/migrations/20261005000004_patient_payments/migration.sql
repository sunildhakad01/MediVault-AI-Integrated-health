-- Phase 5 · patient online payments. A patient's request context has no tenant, so
-- invoice_payments (hospital-only RLS) was unwritable for the "pay my invoice" flow.
-- This policy lets the patient context read and write payment rows of their OWN
-- invoices only; the API writes them after its own checks (order for the stored
-- total; capture only after the gateway signature verifies).
-- Also completes the column grants mv_payment_webhook needs (ORDER BY "createdAt",
-- version increment).
--
-- rollback: DROP POLICY "patient_own_payments" ON "invoice_payments";
--   REVOKE SELECT ("createdAt") ON "invoice_payments" FROM mv_definer;
--   REVOKE SELECT ("version") ON "invoices" FROM mv_definer;

CREATE POLICY "patient_own_payments" ON "invoice_payments"
  USING (EXISTS (SELECT 1 FROM invoices i WHERE i.id = "invoiceId" AND i."patientId" = mv_ctx('patient_id')))
  WITH CHECK (EXISTS (SELECT 1 FROM invoices i WHERE i.id = "invoiceId" AND i."patientId" = mv_ctx('patient_id')
                      AND i."hospitalId" = "hospitalId"));

GRANT SELECT ("createdAt") ON "invoice_payments" TO mv_definer;
GRANT SELECT ("version") ON "invoices" TO mv_definer;
