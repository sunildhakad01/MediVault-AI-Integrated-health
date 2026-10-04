// MediVault worker — scheduled jobs that must not run inside the API process
// (brief §11: no node-cron in the API). One instance per deployment.
//   audit.seal          every 5 s   hash-chain new audit rows (as mv_audit_sealer)
//   reminders           every 60 s  medication reminders; 09:00 IST daily digest
//   breakglass.overdue  hourly      alert hospital admins about unreviewed emergency access
//   outbox.drain        every 2 s   deliver committed side effects (notifications, SMS, e-mail)
//   idempotency.expire  hourly      drop idempotency keys past their 24 h window
//   fabric.retry        every 30 s  retired ledger queue (removed in Phase 6)
// Jobs that read across tenants run in the SYSTEM context (platform/db/system.ts).
import { PrismaClient } from '@prisma/client';
import prismaProxy from '../config/prisma.js';
import logger from '../utils/logger.util.js';
import reminders from '../services/reminder.service.js';
import fabricQueue from '../services/fabricQueue.service.js';
import { AUDIT_TABLES, sealBatch } from '../platform/audit/chain.ts';
import { withSystemContext } from '../platform/db/system.ts';
import { runInTx } from '../platform/db/requestTx.ts';
import { drainOutbox } from '../platform/outbox/drain.ts';
import { notifyUser } from '../platform/outbox/outbox.ts';

const db = (prismaProxy as unknown as { $unscoped: PrismaClient }).$unscoped;
const sealer = process.env.AUDIT_SEALER_DATABASE_URL
  ? new PrismaClient({ datasourceUrl: process.env.AUDIT_SEALER_DATABASE_URL })
  : null;

const timers: NodeJS.Timeout[] = [];
let stopping = false;

/** Runs `job` every `ms`, never overlapping itself; failures are logged, never fatal. */
function every(name: string, ms: number, job: () => Promise<unknown>) {
  let running = false;
  const tick = async () => {
    if (running || stopping) return;
    running = true;
    try {
      await job();
    } catch (err) {
      logger.error(`[worker] ${name} failed: ${(err as Error).message}`);
    } finally {
      running = false;
    }
  };
  timers.push(setInterval(tick, ms));
  void tick();
}

/** Runs a legacy service function (which uses the shared client) in the system context. */
const asSystem = (reason: string, fn: () => Promise<unknown>) =>
  withSystemContext(db, reason, (tx) => runInTx(tx, fn as () => Promise<unknown>), 60_000);

// ── audit.seal ───────────────────────────────────────────────────────────────
if (sealer) {
  every('audit.seal', 5_000, async () => {
    for (const table of AUDIT_TABLES) {
      const n = await withSystemContext(sealer, 'audit.seal', (tx) => sealBatch(tx, table), 30_000);
      if (n) logger.info(`[worker] audit.seal sealed ${n} ${table} row(s)`);
    }
  });
} else {
  logger.warn('[worker] AUDIT_SEALER_DATABASE_URL not set: audit rows are not being sealed');
}

// ── reminders ────────────────────────────────────────────────────────────────
let lastDigestDay = '';
every('reminders', 60_000, async () => {
  await asSystem('medication-reminders', reminders.fireReminders);
  const ist = new Date(Date.now() + 5.5 * 3_600_000);
  const day = ist.toISOString().slice(0, 10);
  if (ist.getUTCHours() === 9 && lastDigestDay !== day) {
    lastDigestDay = day;
    await asSystem('medication-digest', reminders.fireDailyDigest);
  }
});

// ── breakglass.overdue ───────────────────────────────────────────────────────
every('breakglass.overdue', 3_600_000, () =>
  withSystemContext(db, 'breakglass-overdue', async (tx) => {
    const overdue = await tx.breakGlassSession.findMany({
      where: { reviewedAt: null, reviewDueAt: { lt: new Date() } },
      select: { id: true, hospitalId: true, reviewDueAt: true },
    });
    for (const s of overdue) {
      const already = await tx.outboxEvent.count({
        where: { topic: 'notification', payload: { path: ['metadata', 'overdueBreakGlassId'], equals: s.id } },
      });
      if (already) continue;
      const admins = await tx.hospitalMembership.findMany({
        where: { hospitalId: s.hospitalId, role: 'hospital_admin', status: 'ACTIVE' },
        select: { userId: true },
      });
      for (const a of admins) {
        await notifyUser(
          tx,
          {
            userId: a.userId,
            type: 'alert',
            title: 'Emergency access review overdue',
            message: 'An emergency (break-glass) access to a patient record has not been reviewed within 72 hours.',
            metadata: { overdueBreakGlassId: s.id },
          },
          s.hospitalId,
        );
      }
    }
  }),
);

// ── outbox.drain ─────────────────────────────────────────────────────────────
every('outbox.drain', 2_000, async () => {
  const { delivered, failed } = await drainOutbox(db, () => stopping);
  if (delivered || failed) logger.info(`[worker] outbox.drain delivered ${delivered}, failed ${failed}`);
});

// ── idempotency.expire ───────────────────────────────────────────────────────
every('idempotency.expire', 3_600_000, async () => {
  const { count } = await db.idempotencyKey.deleteMany({ where: { expiresAt: { lt: new Date() } } });
  if (count) logger.info(`[worker] idempotency.expire removed ${count} key(s)`);
});

// ── fabric.retry (retired ledger) ────────────────────────────────────────────
every('fabric.retry', 30_000, () => fabricQueue.retryPending());

logger.info(
  '[worker] started: audit.seal, reminders, breakglass.overdue, outbox.drain, idempotency.expire, fabric.retry',
);

async function shutdown() {
  stopping = true;
  timers.forEach(clearInterval);
  await Promise.allSettled([db.$disconnect(), sealer?.$disconnect()]);
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
