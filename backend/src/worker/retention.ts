// Retention pruning (brief Phase 7.1, Audit §7.6 unbounded growth). Operational data only:
// clinical, consent, financial and audit rows are never deleted, and login_history (a
// security log, CERT-In ≥ 180 days) is not touched — the API role cannot delete from it.
// Deletes run in small batches so no long lock is held.
import type { PrismaClient } from '@prisma/client';
import { withSystemContext } from '../platform/db/system.ts';

const DAY = 86_400_000;

/** table → rows that may go (retention in days, measured on the column shown). */
export const RETENTION = [
  { table: 'otp_logs', where: `"expiresAt" < $1`, days: 30, note: 'one-time codes, 30 days after expiry' },
  {
    table: 'auth_sessions',
    where: `COALESCE("revokedAt", "absoluteExpiresAt") < $1`,
    days: 180,
    note: 'ended sessions, 180 days after they ended',
  },
  { table: 'outbox_events', where: `"processedAt" < $1`, days: 30, note: 'delivered side effects, 30 days' },
  { table: 'notifications', where: `"read" AND "createdAt" < $1`, days: 365, note: 'read in-app notices, 1 year' },
  { table: 'idempotency_keys', where: `"expiresAt" < $1`, days: 0, note: 'replay keys past their 24 h window' },
] as const;

const BATCH = 2_000;

export async function pruneRetention(db: PrismaClient, now = new Date()): Promise<Record<string, number>> {
  const removed: Record<string, number> = {};
  for (const r of RETENTION) {
    const cutoff = new Date(now.getTime() - r.days * DAY);
    let total = 0;
    for (;;) {
      const n = await withSystemContext(db, 'retention.prune', (tx) =>
        tx.$executeRawUnsafe(
          `DELETE FROM "${r.table}" WHERE ctid IN (SELECT ctid FROM "${r.table}" WHERE ${r.where} LIMIT ${BATCH})`,
          cutoff,
        ),
      );
      total += n;
      if (n < BATCH) break;
    }
    removed[r.table] = total;
  }
  return removed;
}
