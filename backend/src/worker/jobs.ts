// Scheduled jobs on BullMQ / Valkey (brief Phase 7.1, B-36 #1). Every schedule is
// registered with upsertJobScheduler under a fixed id, so N worker replicas share one
// schedule and each tick runs on exactly one of them. Jobs retry with back-off; a job that
// fails its last attempt is copied to the `dead-letter` queue and logged. Anything that
// must happen once per tick is also deduplicated in the data (outbox dedupe keys).
//   audit-seal   audit.seal          every 5 s   hash-chain new audit rows (mv_audit_sealer)
//   outbox       outbox.drain        every 2 s   deliver committed side effects
//   reminders    reminders.minute    each minute medication reminders (IST minute of the tick)
//   reminders    reminders.digest    09:00 IST   daily digest
//   maintenance  breakglass.overdue  hourly      alert admins about unreviewed emergency access
//   maintenance  retention.prune     02:23 IST   retention pruning (retention.ts)
//   maintenance  audit.verify        10 min      recompute every audit chain (result: mv_audit_verify_ok)
import { Queue, Worker, type ConnectionOptions, type Job, type RepeatOptions } from 'bullmq';
import type { PrismaClient } from '@prisma/client';
import { logger } from '../platform/log/logger.ts';
import reminders from '../services/reminder.service.js';
import { AUDIT_TABLES, sealBatch, verifyChain } from '../platform/audit/chain.ts';
import { withSystemContext } from '../platform/db/system.ts';
import { runInTx } from '../platform/db/requestTx.ts';
import { drainOutbox } from '../platform/outbox/drain.ts';
import { notifyUser } from '../platform/outbox/outbox.ts';
import { pruneRetention } from './retention.ts';
import { registerWorkerMetrics } from './metrics.ts';
import { SpanStatusCode, trace } from '@opentelemetry/api';

const tracer = trace.getTracer('medivault-worker');

export const QUEUES = ['audit-seal', 'outbox', 'reminders', 'maintenance'] as const;
export type QueueName = (typeof QUEUES)[number];
export const DEAD_LETTER = 'dead-letter';

export interface Schedule {
  queue: QueueName;
  id: string;
  repeat: Omit<RepeatOptions, 'key'>;
}

export const SCHEDULES: Schedule[] = [
  { queue: 'audit-seal', id: 'audit.seal', repeat: { every: 5_000 } },
  { queue: 'outbox', id: 'outbox.drain', repeat: { every: 2_000 } },
  { queue: 'reminders', id: 'reminders.minute', repeat: { pattern: '0 * * * * *', tz: 'Asia/Kolkata' } },
  { queue: 'reminders', id: 'reminders.digest', repeat: { pattern: '0 0 9 * * *', tz: 'Asia/Kolkata' } },
  { queue: 'maintenance', id: 'breakglass.overdue', repeat: { pattern: '0 7 * * * *' } },
  { queue: 'maintenance', id: 'retention.prune', repeat: { pattern: '0 23 2 * * *', tz: 'Asia/Kolkata' } },
  { queue: 'maintenance', id: 'audit.verify', repeat: { every: 600_000 } },
];

export interface WorkerDeps {
  connection: ConnectionOptions;
  /** mv_app connection, used in the system context. */
  db: PrismaClient;
  /** mv_audit_sealer connection; sealing is skipped without it. */
  sealer: PrismaClient | null;
  /** Key prefix (tests isolate runs). */
  prefix?: string;
  /** Override schedules (tests run reminders every second). */
  schedules?: Schedule[];
}

export interface WorkerHandle {
  /** Completed-job counts per job name (this process only). */
  completed: Map<string, number>;
  stop: () => Promise<void>;
}

/** The time a scheduled job was due (not when it happened to start). */
const dueAt = (job: Job) => new Date(job.timestamp + (job.opts.delay ?? 0));

/** Runs a legacy service function (which uses the shared client) in the system context. */
const asSystem = <T>(db: PrismaClient, reason: string, fn: () => Promise<T>) =>
  withSystemContext(db, reason, (tx) => runInTx(tx, fn), 60_000);

const SEAL_BATCH = 500;
const SEAL_TICK_BUDGET_MS = 4_000;

/**
 * Seals until each table has caught up, within a time budget, in one short transaction per batch.
 * One batch per tick capped sealing at 100 rows a second, and a surge writes more (V7: 42 minutes
 * of lag at 300 rows a second).
 */
export async function sealPending(
  sealer: PrismaClient,
  stopping: () => boolean = () => false,
  budgetMs = SEAL_TICK_BUDGET_MS,
): Promise<number> {
  const deadline = Date.now() + budgetMs;
  const sealed = new Map<(typeof AUDIT_TABLES)[number], number>();
  // A batch per table in turn, so a table with a backlog cannot keep the others waiting.
  let pending = [...AUDIT_TABLES];
  while (pending.length) {
    const next: typeof pending = [];
    for (const table of pending) {
      const n = await withSystemContext(sealer, 'audit.seal', (tx) => sealBatch(tx, table, SEAL_BATCH), 30_000);
      sealed.set(table, (sealed.get(table) ?? 0) + n);
      if (n === SEAL_BATCH) next.push(table);
    }
    pending = stopping() || Date.now() >= deadline ? [] : next;
  }
  let total = 0;
  for (const [table, n] of sealed) {
    if (n) logger.info(`[worker] audit.seal sealed ${n} ${table} row(s)`);
    total += n;
  }
  return total;
}

function processors(deps: WorkerDeps, stopping: () => boolean): Record<string, (job: Job) => Promise<unknown>> {
  const { db, sealer } = deps;
  return {
    'audit.seal': async () => (sealer ? sealPending(sealer, stopping) : 0),
    // The whole chain of each table, recomputed (Phase 12.4: tamper alert). The result is the
    // job's return value; the metrics read the latest completed run (worker/metrics.ts).
    'audit.verify': async () => {
      if (!sealer) return null;
      const result: Record<string, boolean> = {};
      for (const table of AUDIT_TABLES) {
        const r = await withSystemContext(sealer, 'audit.verify', (tx) => verifyChain(tx, table), 300_000);
        result[table] = r.ok;
        if (!r.ok) logger.error(`[worker] audit.verify: ${table} chain broken at seq ${r.brokenAtSeq} (${r.reason})`);
      }
      return result;
    },
    'outbox.drain': async () => {
      const r = await drainOutbox(db, stopping);
      if (r.delivered || r.failed) logger.info(`[worker] outbox.drain delivered ${r.delivered}, failed ${r.failed}`);
      return r;
    },
    'reminders.minute': (job) => asSystem(db, 'medication-reminders', () => reminders.fireReminders(dueAt(job))),
    'reminders.digest': (job) => asSystem(db, 'medication-digest', () => reminders.fireDailyDigest(dueAt(job))),
    'breakglass.overdue': () =>
      withSystemContext(db, 'breakglass-overdue', async (tx) => {
        const overdue = await tx.breakGlassSession.findMany({
          where: { reviewedAt: null, reviewDueAt: { lt: new Date() } },
          select: { id: true, hospitalId: true },
        });
        let sent = 0;
        for (const s of overdue) {
          const admins = await tx.hospitalMembership.findMany({
            where: { hospitalId: s.hospitalId, role: 'hospital_admin', status: 'ACTIVE' },
            select: { userId: true },
          });
          for (const a of admins) {
            const written = await notifyUser(
              tx,
              {
                userId: a.userId,
                type: 'alert',
                title: 'Emergency access review overdue',
                message: 'An emergency (break-glass) access to a patient record has not been reviewed within 72 hours.',
                metadata: { overdueBreakGlassId: s.id },
              },
              s.hospitalId,
              `breakglass-overdue:${s.id}:${a.userId}`,
            );
            if (written) sent++;
          }
        }
        return sent;
      }),
    'retention.prune': async () => {
      const removed = await pruneRetention(db);
      const total = Object.values(removed).reduce((a, b) => a + b, 0);
      if (total) logger.info(`[worker] retention.prune ${JSON.stringify(removed)}`);
      return removed;
    },
  };
}

export async function startWorker(deps: WorkerDeps): Promise<WorkerHandle> {
  const prefix = deps.prefix ?? 'mv';
  const schedules = deps.schedules ?? SCHEDULES;
  let stopping = false;
  const handlers = processors(deps, () => stopping);
  const completed = new Map<string, number>();
  const deadLetter = new Queue(DEAD_LETTER, { connection: deps.connection, prefix });
  const queues = new Map(QUEUES.map((q) => [q, new Queue(q, { connection: deps.connection, prefix })]));

  // Idempotent: the same scheduler id on every replica is one schedule.
  for (const s of schedules) {
    await queues.get(s.queue)?.upsertJobScheduler(s.id, s.repeat, {
      name: s.id,
      opts: {
        attempts: 3,
        backoff: { type: 'exponential', delay: 5_000 },
        removeOnComplete: { count: 100 },
        removeOnFail: { count: 1_000 },
      },
    });
  }

  const workers = QUEUES.filter((q) => schedules.some((s) => s.queue === q)).map((q) => {
    const w = new Worker(
      q,
      async (job) => {
        const run = handlers[job.name];
        if (!run) throw new Error(`no processor for ${job.name}`);
        // One span per job (BullMQ has no auto-instrumentation); Prisma / Valkey spans nest in it.
        return tracer.startActiveSpan(`job ${job.name}`, async (span) => {
          span.setAttributes({ 'mv.queue': q, 'mv.job': job.name, 'mv.attempt': job.attemptsMade + 1 });
          try {
            return await run(job);
          } catch (err) {
            span.setStatus({ code: SpanStatusCode.ERROR });
            throw err;
          } finally {
            span.end();
          }
        });
      },
      { connection: deps.connection, prefix, concurrency: 1 },
    );
    w.on('completed', (job) => completed.set(job.name, (completed.get(job.name) ?? 0) + 1));
    w.on('failed', (job, err) => {
      if (!job) return;
      const final = job.attemptsMade >= (job.opts.attempts ?? 1);
      logger.error(
        `[worker] ${job.name} failed (attempt ${job.attemptsMade}${final ? ', final' : ''}): ${err.message}`,
      );
      if (final) {
        void deadLetter
          .add(job.name, {
            queue: q,
            jobId: job.id,
            error: err.message.slice(0, 500),
            failedAt: new Date().toISOString(),
          })
          .catch((e: Error) => logger.error(`[worker] dead-letter write failed: ${e.message}`));
      }
    });
    w.on('error', (err) => logger.error(`[worker] ${q} worker error: ${err.message}`));
    return w;
  });

  registerWorkerMetrics({ queues, deadLetter, db: deps.db, sealer: deps.sealer });
  logger.info(`[worker] started: ${schedules.map((s) => s.id).join(', ')}`);
  return {
    completed,
    stop: async () => {
      stopping = true;
      // close() waits for the job in progress on each worker to finish.
      await Promise.allSettled(workers.map((w) => w.close()));
      await Promise.allSettled([...queues.values(), deadLetter].map((qq) => qq.close()));
    },
  };
}
