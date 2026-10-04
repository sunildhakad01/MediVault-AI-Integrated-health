-- Phase 7.1: scheduled jobs may run on any of N workers and may be retried; an event that
-- must happen once (a medication reminder for one minute, a daily digest, an overdue
-- break-glass alert) carries a dedupe key, and the second insert is a no-op.
-- rollback: DROP INDEX "outbox_events_dedupeKey_key"; ALTER TABLE outbox_events DROP COLUMN "dedupeKey";
ALTER TABLE "outbox_events" ADD COLUMN "dedupeKey" VARCHAR(200);
CREATE UNIQUE INDEX "outbox_events_dedupeKey_key" ON "outbox_events"("dedupeKey");
