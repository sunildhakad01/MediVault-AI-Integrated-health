// Worker metrics (brief Phase 12.2–12.4), read when Prometheus scrapes: background queues and the
// dead-letter queue, the outbox, audit-seal lag and chain verification, WAL archiving.
// Counts and ages only — nothing from a job's or an event's payload.
import type { Queue } from 'bullmq';
import type { PrismaClient } from '@prisma/client';
import { AUDIT_TABLES } from '../platform/audit/chain.ts';
import { withSystemContext } from '../platform/db/system.ts';
import { scrapedGauge } from '../platform/metrics.ts';

interface Deps {
  queues: Map<string, Queue>;
  deadLetter: Queue;
  db: PrismaClient;
  sealer: PrismaClient | null;
}

let current: Deps | null = null;

/** Registers the gauges once per process; a later call (tests restart the worker) swaps the deps. */
export function registerWorkerMetrics(deps: Deps) {
  const first = current === null;
  current = deps;
  if (!first) return;

  const allQueues = () => (current ? [...current.queues.entries(), ['dead-letter', current.deadLetter] as const] : []);

  scrapedGauge('mv_queue_jobs', 'Background jobs by queue and state', ['queue', 'state'], async (set) => {
    for (const [name, q] of allQueues()) {
      const counts = await q.getJobCounts('waiting', 'active', 'delayed', 'failed');
      for (const [state, n] of Object.entries(counts)) set({ queue: name, state }, n);
    }
  });

  scrapedGauge('mv_queue_oldest_waiting_seconds', 'Age of the oldest waiting job', ['queue'], async (set) => {
    for (const [name, q] of allQueues()) {
      const [oldest] = await q.getJobs(['waiting'], 0, 0, true);
      set({ queue: name }, oldest ? Math.max(0, (Date.now() - oldest.timestamp) / 1000) : 0);
    }
  });

  scrapedGauge('mv_outbox_pending', 'Outbox events not yet delivered', [], async (set) => {
    if (!current) return;
    const n = await withSystemContext(current.db, 'metrics', (tx) =>
      tx.outboxEvent.count({ where: { processedAt: null } }),
    );
    set({}, n);
  });

  scrapedGauge(
    'mv_audit_unsealed_oldest_seconds',
    'Age of the oldest audit row not yet sealed into the chain',
    ['table'],
    async (set) => {
      const sealer = current?.sealer;
      if (!sealer) return;
      for (const table of AUDIT_TABLES) {
        const rows = await withSystemContext(sealer, 'metrics', (tx) =>
          tx.$queryRawUnsafe<Array<{ age: number | null }>>(
            `SELECT extract(epoch FROM clock_timestamp() - min("occurredAt"))::float8 AS age FROM "${table}" WHERE "sealedAt" IS NULL`,
          ),
        );
        set({ table }, Math.max(0, rows[0]?.age ?? 0));
      }
    },
  );

  scrapedGauge(
    'mv_audit_verify_ok',
    '1 when the last chain verification of the table succeeded (worker job audit.verify)',
    ['table'],
    async (set) => {
      const q = current?.queues.get('maintenance');
      if (!q) return;
      const recent = await q.getJobs(['completed'], 0, 50);
      const last = recent
        .filter((j) => j.name === 'audit.verify' && j.returnvalue)
        .sort((a, b) => (b.finishedOn ?? 0) - (a.finishedOn ?? 0))[0];
      if (!last) return;
      for (const [table, ok] of Object.entries(last.returnvalue as Record<string, boolean>)) set({ table }, ok ? 1 : 0);
    },
  );

  // WAL shipping to the backup repository (pg_stat_archiver is readable by every role).
  scrapedGauge(
    'mv_wal_archive_failed_total',
    'WAL segments that failed to archive (since stats reset)',
    [],
    async (set) => {
      if (!current) return;
      const [r] = await current.db.$queryRawUnsafe<Array<{ failed: bigint }>>(
        'SELECT failed_count AS failed FROM pg_stat_archiver',
      );
      if (r) set({}, Number(r.failed));
    },
  );
  scrapedGauge(
    'mv_wal_archive_last_success_timestamp_seconds',
    'When the last WAL segment was archived',
    [],
    async (set) => {
      if (!current) return;
      const [r] = await current.db.$queryRawUnsafe<Array<{ at: number | null }>>(
        'SELECT extract(epoch FROM last_archived_time)::float8 AS at FROM pg_stat_archiver',
      );
      if (r?.at) set({}, r.at);
    },
  );
  // Complete segments written after the last archived one: 0 on an idle database (no new segment,
  // however old the last success), growing when archive_command hangs without failing.
  // Segment numbers from the file names (16 MB segments: 256 per log id).
  scrapedGauge('mv_wal_segments_unarchived', 'Completed WAL segments not yet archived', [], async (set) => {
    if (!current) return;
    const [r] = await current.db.$queryRawUnsafe<Array<{ n: bigint | null }>>(
      `SELECT (('x' || substr(cur, 9, 8))::bit(32)::bigint * 256 + ('x' || substr(cur, 17, 8))::bit(32)::bigint)
              - (('x' || substr(last, 9, 8))::bit(32)::bigint * 256 + ('x' || substr(last, 17, 8))::bit(32)::bigint) - 1 AS n
         FROM (SELECT pg_walfile_name(pg_current_wal_lsn()) AS cur, last_archived_wal AS last FROM pg_stat_archiver) s
         WHERE last ~ '^[0-9A-F]{24}'`,
    );
    if (r?.n != null) set({}, Math.max(0, Number(r.n)));
  });
}
