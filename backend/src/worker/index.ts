// MediVault worker — scheduled jobs on BullMQ (src/worker/jobs.ts); never in the API
// process (brief §11). Any number of replicas may run: schedules are shared through
// Valkey and each tick runs once. SIGTERM/SIGINT finish the job in progress, then exit.
import './tracing-boot.ts'; // first: instrumentation before ioredis / BullMQ / Prisma load
import { PrismaClient } from '@prisma/client';
import prismaProxy from '../config/prisma.js';
import { logger } from '../platform/log/logger.ts';
import { startWorker } from './jobs.ts';
import { startMetricsServer } from '../platform/metrics.ts';

const redisUrl = process.env.REDIS_URL;
if (!redisUrl) {
  logger.error('[worker] REDIS_URL is required: schedules and locks live in Valkey');
  process.exit(1);
}

const db = (prismaProxy as unknown as { $unscoped: PrismaClient }).$unscoped;
const sealer = process.env.AUDIT_SEALER_DATABASE_URL
  ? new PrismaClient({ datasourceUrl: process.env.AUDIT_SEALER_DATABASE_URL })
  : null;
if (!sealer) logger.warn('[worker] AUDIT_SEALER_DATABASE_URL not set: audit rows are not being sealed');

// BullMQ needs blocking commands: no per-request retry limit on its connections.
const connection = { url: redisUrl, maxRetriesPerRequest: null } as const;

const handle = await startWorker({ connection: connection as never, db, sealer });
const metricsServer = startMetricsServer(); // METRICS_PORT (internal network only)

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info(`[worker] ${signal}: finishing the job in progress`);
  const force = setTimeout(() => {
    logger.error('[worker] shutdown timed out; exiting');
    process.exit(1);
  }, 60_000);
  force.unref();
  metricsServer?.close();
  await handle.stop();
  await Promise.allSettled([db.$disconnect(), sealer?.$disconnect()]);
  logger.info('[worker] stopped');
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
