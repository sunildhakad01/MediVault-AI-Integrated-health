-- Phase 11.12 · AI usage and daily caps (brief §6 Phase 11.12, AI-10).
--
-- 1. ai_audit records the tokens the providers reported for each request. The columns are
--    nullable and NULL on every earlier row; the audit chain hashes them only when set
--    (src/platform/audit/chain.ts LATER_COLUMNS), so rows sealed before this migration
--    still verify.
-- 2. mv_ai_usage_today(actor, hospital): today's tokens and cost (India Standard Time
--    day) of one user and of one hospital, for the API's daily caps. SECURITY DEFINER
--    because ai_audit is append-only for mv_app and readable only within a tenant; it
--    returns four sums, never a row.
--
-- rollback: DROP FUNCTION mv_ai_usage_today(text, text); DROP POLICY "definer_read" ON "ai_audit";
--   REVOKE SELECT ON "ai_audit" FROM mv_definer; DROP INDEX "ai_audit_hospitalId_occurredAt_idx";
--   ALTER TABLE "ai_audit" DROP CONSTRAINT "ai_audit_tokens_chk", DROP COLUMN "inputTokens",
--   DROP COLUMN "outputTokens".

ALTER TABLE "ai_audit" ADD COLUMN "inputTokens" INTEGER, ADD COLUMN "outputTokens" INTEGER;
ALTER TABLE "ai_audit" ADD CONSTRAINT "ai_audit_tokens_chk"
  CHECK (("inputTokens" IS NULL OR "inputTokens" >= 0) AND ("outputTokens" IS NULL OR "outputTokens" >= 0));
CREATE INDEX "ai_audit_hospitalId_occurredAt_idx" ON "ai_audit"("hospitalId", "occurredAt");

GRANT SELECT ("actorUserId", "hospitalId", "occurredAt", "inputTokens", "outputTokens", "costMicroInr")
  ON "ai_audit" TO mv_definer;
CREATE POLICY "definer_read" ON "ai_audit" FOR SELECT TO mv_definer USING (true);

CREATE OR REPLACE FUNCTION mv_ai_usage_today(actor text, hospital text)
RETURNS TABLE (user_tokens bigint, user_cost_micro_inr bigint, hospital_tokens bigint, hospital_cost_micro_inr bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT
    COALESCE(sum(COALESCE(a."inputTokens", 0) + COALESCE(a."outputTokens", 0)) FILTER (WHERE a."actorUserId" = actor), 0)::bigint,
    COALESCE(sum(a."costMicroInr") FILTER (WHERE a."actorUserId" = actor), 0)::bigint,
    COALESCE(sum(COALESCE(a."inputTokens", 0) + COALESCE(a."outputTokens", 0)) FILTER (WHERE a."hospitalId" = hospital), 0)::bigint,
    COALESCE(sum(a."costMicroInr") FILTER (WHERE a."hospitalId" = hospital), 0)::bigint
  FROM ai_audit a
  WHERE a."occurredAt" >= (date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata')
    AND (a."actorUserId" = actor OR (hospital IS NOT NULL AND a."hospitalId" = hospital))
$$;
ALTER FUNCTION mv_ai_usage_today(text, text) OWNER TO mv_definer;
REVOKE ALL ON FUNCTION mv_ai_usage_today(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION mv_ai_usage_today(text, text) TO mv_app;
