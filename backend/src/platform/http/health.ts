// /health/live and /health/ready (brief Phase 7.5, Audit §16). Both are public and carry
// no personal data.
//   live   the process is up and its event loop answers.
//   ready  this replica should receive traffic: PostgreSQL answers, every migration in the
//          image is applied (none failed), and it is not shutting down. Valkey and ClamAV are
//          reported but do not fail readiness: sessions fall back to PostgreSQL and uploads
//          refuse on their own, so taking every replica out of rotation over a cache or
//          scanner outage would turn a partial failure into a full one (decision 2026-10-04).
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { PrismaClient } from '@prisma/client';
import type { Request, Response } from 'express';
import prismaProxy from '../../config/prisma.js';
import { valkey, valkeyReady } from '../cache/valkey.ts';
import { ping as clamdPing } from '../files/clamav.ts';

const db = (prismaProxy as unknown as { $unscoped: PrismaClient }).$unscoped;
const migrationsDir = fileURLToPath(new URL('../../../prisma/migrations/', import.meta.url));

let shuttingDown = false;
/** Called on SIGTERM: readiness fails at once so load balancers stop routing here. */
export const markShuttingDown = () => {
  shuttingDown = true;
};

type Check = 'up' | 'down' | 'not-configured';

const withTimeout = <T>(p: Promise<T>, ms: number, fallback: T): Promise<T> =>
  Promise.race([p, new Promise<T>((r) => setTimeout(() => r(fallback), ms).unref())]);

async function database(): Promise<Check> {
  try {
    return await withTimeout(
      db.$queryRaw`SELECT 1`.then((): Check => 'up'),
      2_000,
      'down',
    );
  } catch {
    return 'down';
  }
}

/** Every migration folder in the image is recorded as finished; none failed or pending. */
async function migrations(): Promise<{ state: Check; pending: number; failed: number }> {
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed path inside the image, no input
    const expected = readdirSync(migrationsDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
    const rows = await withTimeout(
      db.$queryRaw<Array<{ migration_name: string; finished_at: Date | null; rolled_back_at: Date | null }>>`
        SELECT migration_name, finished_at, rolled_back_at FROM _prisma_migrations`,
      2_000,
      null,
    );
    if (!rows) return { state: 'down', pending: expected.length, failed: 0 };
    const applied = new Set(rows.filter((r) => r.finished_at && !r.rolled_back_at).map((r) => r.migration_name));
    const failed = rows.filter((r) => !r.finished_at && !r.rolled_back_at).length;
    const pending = expected.filter((m) => !applied.has(m)).length;
    return { state: pending || failed ? 'down' : 'up', pending, failed };
  } catch {
    return { state: 'down', pending: -1, failed: -1 };
  }
}

async function cache(): Promise<Check> {
  const c = valkey();
  if (!c) return 'not-configured';
  if (!valkeyReady()) return 'down';
  try {
    return (await withTimeout(c.ping(), 1_000, 'timeout')) === 'PONG' ? 'up' : 'down';
  } catch {
    return 'down';
  }
}

export function live(_req: Request, res: Response) {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ status: 'ok' });
}

export async function ready(_req: Request, res: Response) {
  const [pg, mig, valkeyState, clamav] = await Promise.all([database(), migrations(), cache(), clamdPing(1_500)]);
  const ok = !shuttingDown && pg === 'up' && mig.state === 'up';
  res.setHeader('Cache-Control', 'no-store');
  res.status(ok ? 200 : 503).json({
    status: ok ? (valkeyState === 'down' || !clamav ? 'degraded' : 'ok') : 'unavailable',
    shuttingDown,
    checks: {
      database: pg,
      migrations: mig.state,
      ...(mig.state !== 'up' && { pendingMigrations: mig.pending, failedMigrations: mig.failed }),
      valkey: valkeyState,
      clamav: clamav ? 'up' : 'down',
    },
  });
}
