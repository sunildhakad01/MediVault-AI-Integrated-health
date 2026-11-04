// Phase 7.1 / Gate 7: scheduled jobs on BullMQ with two workers sharing one Valkey.
//   a schedule registered by both workers exists once and each tick runs once;
//   a reminder due in a minute is delivered once (outbox dedupe), however many ticks see it;
//   two sealers racing on the same audit table keep one valid chain (advisory lock);
//   retention pruning removes only expired operational rows.
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createRequire } from 'node:module';
import { randomBytes, randomUUID } from 'node:crypto';
import { GenericContainer, type StartedTestContainer } from 'testcontainers';
import { Queue } from 'bullmq';
import { PrismaClient } from '@prisma/client';
import { startTestDb, type TestDb } from './helpers/db.ts';
import { buildTenant, type Tenant } from './helpers/world.ts';

const require = createRequire(import.meta.url);
process.env.MV_KEK = randomBytes(32).toString('base64');
const PASSWORD = 'worker-test-only-0123456789';

let db: TestDb;
let A: Tenant;
let valkey: StartedTestContainer;
let connection: { host: string; port: number; password: string; maxRetriesPerRequest: null };
let appDb: PrismaClient;
let jobs: typeof import('../../src/worker/jobs.ts');

/** IST HH:MM of an instant. */
const istMinute = (t: number) => new Date(t + 5.5 * 3_600_000).toISOString().slice(11, 16);

beforeAll(async () => {
  valkey = await new GenericContainer('valkey/valkey:8-bookworm')
    .withCommand(['valkey-server', '--requirepass', PASSWORD, '--save', ''])
    .withExposedPorts(6379)
    .start();
  connection = {
    host: valkey.getHost(),
    port: valkey.getMappedPort(6379),
    password: PASSWORD,
    maxRetriesPerRequest: null,
  };
  db = await startTestDb();
  process.env.DATABASE_URL = db.urlFor('mv_app');
  A = await buildTenant(db.su, 'A');
  appDb = new PrismaClient({ datasourceUrl: db.urlFor('mv_app') });
  // require (not import): the jobs and the Prisma proxy must share one requestTx instance.
  jobs = require('../../src/worker/jobs.ts') as typeof import('../../src/worker/jobs.ts');
}, 300_000);

afterAll(async () => {
  await appDb?.$disconnect();
  await db?.stop();
  await valkey?.stop();
});

describe('BullMQ schedules across two workers', () => {
  test('one schedule, each tick once; a reminder is delivered once', async () => {
    const now = Date.now();
    const reminder = await db.su.medicationReminder.create({
      data: {
        patientUserId: A.users.patient.userId,
        patientId: A.ids.patient as string,
        medicineName: 'Synthetic medicine',
        frequency: 'OD',
        // This minute and the next two, so the run may cross a minute boundary.
        reminderTimes: [0, 1, 2].map((m) => istMinute(now + m * 60_000)),
      },
    });
    const prefix = `t${randomUUID().slice(0, 8)}`;
    const schedules = [{ queue: 'reminders' as const, id: 'reminders.minute', repeat: { every: 1_000 } }];
    const deps = { connection: connection as never, db: appDb, sealer: null, prefix, schedules };
    const w1 = await jobs.startWorker(deps);
    const w2 = await jobs.startWorker(deps);
    const started = Date.now();
    await new Promise((r) => setTimeout(r, 6_500));
    await Promise.all([w1.stop(), w2.stop()]);
    const elapsed = Date.now() - started;

    const queue = new Queue('reminders', { connection: connection as never, prefix });
    expect(await queue.getJobSchedulersCount()).toBe(1);
    await queue.close();

    const ticks = (w1.completed.get('reminders.minute') ?? 0) + (w2.completed.get('reminders.minute') ?? 0);
    expect(ticks).toBeGreaterThanOrEqual(3);
    // Each 1 s tick ran on one worker only (two workers each running every tick would double this).
    expect(ticks).toBeLessThanOrEqual(Math.ceil(elapsed / 1_000) + 1);

    const rows = await db.su.outboxEvent.findMany({
      where: { dedupeKey: { startsWith: `reminder:${reminder.id}:` } },
      select: { dedupeKey: true },
    });
    const minutesSeen = new Set(rows.map((r) => r.dedupeKey?.slice(-5)));
    expect(rows.length).toBe(minutesSeen.size);
    expect(rows.length).toBeGreaterThanOrEqual(1);
    expect(rows.length).toBeLessThanOrEqual(2);
  }, 60_000);

  test('a job that keeps failing ends in the dead-letter queue', async () => {
    const prefix = `t${randomUUID().slice(0, 8)}`;
    const handle = await jobs.startWorker({
      connection: connection as never,
      db: appDb,
      sealer: null,
      prefix,
      schedules: [{ queue: 'maintenance', id: 'no.such.job', repeat: { every: 60_000 } }],
    });
    const dlq = new Queue(jobs.DEAD_LETTER, { connection: connection as never, prefix });
    let dead = 0;
    for (let i = 0; i < 60 && !dead; i++) {
      await new Promise((r) => setTimeout(r, 1_000));
      dead = await dlq.count();
    }
    await handle.stop();
    expect(dead).toBe(1);
    const [job] = await dlq.getJobs(['waiting', 'delayed']);
    expect(job?.data).toMatchObject({ queue: 'maintenance', error: 'no processor for no.such.job' });
    await dlq.close();
  }, 90_000);
});

describe('audit sealing under concurrency', () => {
  test('two sealers racing on one table keep one valid chain', async () => {
    const { sealBatch, verifyChain } =
      require('../../src/platform/audit/chain.ts') as typeof import('../../src/platform/audit/chain.ts');
    const { withSystemContext } =
      require('../../src/platform/db/system.ts') as typeof import('../../src/platform/db/system.ts');
    const old = new Date(Date.now() - 120_000);
    await db.su.accessAudit.createMany({
      data: Array.from({ length: 300 }, () => ({
        actorRole: 'doctor',
        resourceType: 'test',
        action: 'READ' as const,
        basis: 'NONE',
        decision: 'ALLOW',
        occurredAt: old,
      })),
    });
    const sealer = new PrismaClient({ datasourceUrl: db.urlFor('mv_audit_sealer') });
    const seal = () => withSystemContext(sealer, 'audit.seal', (tx) => sealBatch(tx, 'access_audit', 100), 30_000);
    for (let i = 0; i < 4; i++) await Promise.all([seal(), seal()]);
    const result = await withSystemContext(sealer, 'audit.verify', (tx) => verifyChain(tx, 'access_audit'), 60_000);
    await sealer.$disconnect();
    expect(result.ok).toBe(true);
    expect(result.checked).toBeGreaterThanOrEqual(300);
  }, 120_000);

  test('one tick catches up on a backlog larger than a batch; the chain stays valid', async () => {
    const { verifyChain } =
      require('../../src/platform/audit/chain.ts') as typeof import('../../src/platform/audit/chain.ts');
    const { withSystemContext } =
      require('../../src/platform/db/system.ts') as typeof import('../../src/platform/db/system.ts');
    const old = new Date(Date.now() - 120_000);
    await db.su.accessAudit.createMany({
      data: Array.from({ length: 1_300 }, () => ({
        actorRole: 'doctor',
        resourceType: 'backlog',
        action: 'READ' as const,
        basis: 'NONE',
        decision: 'ALLOW',
        occurredAt: old,
      })),
    });
    const sealer = new PrismaClient({ datasourceUrl: db.urlFor('mv_audit_sealer') });
    const sealed = await jobs.sealPending(sealer, () => false, 60_000);
    expect(sealed).toBeGreaterThanOrEqual(1_300);
    expect(await db.su.accessAudit.count({ where: { resourceType: 'backlog', sealedAt: null } })).toBe(0);
    const result = await withSystemContext(sealer, 'audit.verify', (tx) => verifyChain(tx, 'access_audit'), 60_000);
    await sealer.$disconnect();
    expect(result.ok).toBe(true);
  }, 120_000);
});

describe('retention pruning', () => {
  test('only expired operational rows go; security and clinical data stay', async () => {
    const { pruneRetention } =
      require('../../src/worker/retention.ts') as typeof import('../../src/worker/retention.ts');
    const day = 86_400_000;
    const ago = (d: number) => new Date(Date.now() - d * day);
    await db.su.otpLog.createMany({
      data: [
        { identifier: 'old@test.invalid', type: 'registration', otpHash: 'x', expiresAt: ago(40) },
        { identifier: 'new@test.invalid', type: 'registration', otpHash: 'x', expiresAt: ago(1) },
      ] as never,
    });
    const historyBefore = await db.su.loginHistory.count();
    const removed = await pruneRetention(appDb);
    expect(removed.otp_logs).toBeGreaterThanOrEqual(1);
    expect(await db.su.otpLog.count({ where: { identifier: 'old@test.invalid' } })).toBe(0);
    expect(await db.su.otpLog.count({ where: { identifier: 'new@test.invalid' } })).toBe(1);
    expect(await db.su.loginHistory.count()).toBe(historyBefore);
    expect(Object.keys(removed)).not.toContain('login_history');
  });
});
