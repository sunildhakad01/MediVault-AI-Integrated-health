-- Phase 5 · payment webhook (B-04, F-BE-1). Gateway webhooks arrive without a
-- session, so the API cannot know the tenant. mv_payment_webhook (SECURITY DEFINER,
-- owned by mv_definer) does exactly one thing: record the event id once and, for
-- a captured payment, mark the matching created payment captured and its invoice
-- paid — only if the order exists, the amount equals the stored paise and the
-- invoice is still unpaid. It returns an outcome code, never invoice data.
-- The API verifies the webhook signature before calling it.
--
-- rollback: DROP FUNCTION mv_payment_webhook(text, text, text, text, text, text, int);
--   DROP POLICY "definer_payment" ON "invoice_payments"; DROP POLICY "definer_payment" ON "invoices";
--   REVOKE the column grants below from mv_definer.

GRANT SELECT ("id", "invoiceId", "hospitalId", "amountPaise", "status", "gatewayOrderId", "gatewayPaymentId")
  ON "invoice_payments" TO mv_definer;
GRANT UPDATE ("status", "gatewayPaymentId", "capturedAt", "updatedAt") ON "invoice_payments" TO mv_definer;
GRANT SELECT ("id", "status", "totalPaise", "hospitalId") ON "invoices" TO mv_definer;
GRANT UPDATE ("status", "paidAt", "paymentMethod", "paymentReference", "updatedAt", "version") ON "invoices" TO mv_definer;

CREATE POLICY "definer_payment" ON "invoice_payments" FOR ALL TO mv_definer USING (true) WITH CHECK (true);
CREATE POLICY "definer_payment" ON "invoices" FOR UPDATE TO mv_definer USING (true) WITH CHECK (true);

CREATE OR REPLACE FUNCTION mv_payment_webhook(
  p_provider text, p_event_id text, p_event text, p_payload_hash text,
  p_order_id text, p_payment_id text, p_amount_paise int
) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  inserted uuid;
  pay record;
  inv record;
BEGIN
  INSERT INTO payment_webhook_events (provider, "eventId", event, "payloadHash")
  VALUES (p_provider, p_event_id, p_event, p_payload_hash)
  ON CONFLICT (provider, "eventId") DO NOTHING
  RETURNING id INTO inserted;
  IF inserted IS NULL THEN RETURN 'duplicate'; END IF;

  IF p_event <> 'payment.captured' THEN
    UPDATE payment_webhook_events SET "processedAt" = now() WHERE id = inserted;
    RETURN 'ignored';
  END IF;

  SELECT id, "invoiceId", "amountPaise", status INTO pay
    FROM invoice_payments WHERE "gatewayOrderId" = p_order_id
    ORDER BY "createdAt" DESC LIMIT 1 FOR UPDATE;
  IF NOT FOUND THEN RETURN 'unknown_order'; END IF;
  UPDATE payment_webhook_events SET "invoiceId" = pay."invoiceId" WHERE id = inserted;

  SELECT id, status, "totalPaise" INTO inv FROM invoices WHERE id = pay."invoiceId" FOR UPDATE;
  IF pay.status = 'captured' OR inv.status = 'paid' THEN
    UPDATE payment_webhook_events SET "processedAt" = now() WHERE id = inserted;
    RETURN 'already_paid';
  END IF;
  IF p_amount_paise IS DISTINCT FROM pay."amountPaise" OR pay."amountPaise" <> inv."totalPaise" THEN
    RETURN 'amount_mismatch';
  END IF;

  UPDATE invoice_payments SET status = 'captured', "gatewayPaymentId" = p_payment_id,
         "capturedAt" = now(), "updatedAt" = now()
   WHERE id = pay.id;
  UPDATE invoices SET status = 'paid', "paidAt" = now(), "paymentMethod" = 'razorpay',
         "paymentReference" = p_payment_id, "updatedAt" = now(), version = version + 1
   WHERE id = inv.id;
  UPDATE payment_webhook_events SET "processedAt" = now() WHERE id = inserted;
  RETURN 'captured';
END $$;

ALTER FUNCTION mv_payment_webhook(text, text, text, text, text, text, int) OWNER TO mv_definer;
REVOKE ALL ON FUNCTION mv_payment_webhook(text, text, text, text, text, text, int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION mv_payment_webhook(text, text, text, text, text, text, int) TO mv_app;
