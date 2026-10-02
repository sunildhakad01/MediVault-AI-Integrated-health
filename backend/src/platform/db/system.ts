// SYSTEM context: bypasses row-level security (app.bypass = 'on').
// Only for worker maintenance jobs (sealing, retention, migrations of data).
// HTTP code must never import this module — enforced by ESLint
// (no-restricted-imports in routes, controllers, middlewares and modules).
import type { Prisma } from '@prisma/client';
import { applyContext } from './rls.ts';

// Any Prisma client, base or $extends()-ed: their overloaded $transaction
// signatures differ, so only the interactive form used below is assumed.
type Transactional = { $transaction: unknown };
type Interactive<T> = (fn: (tx: Prisma.TransactionClient) => Promise<T>, o?: object) => Promise<T>;

export function withSystemContext<T>(
  client: Transactional,
  reason: string,
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
  timeoutMs = 120_000,
): Promise<T> {
  if (!reason || reason.length < 5) throw new Error('withSystemContext requires a reason');
  const run = client.$transaction as Interactive<T>;
  return run.call(
    client,
    async (tx) => {
      await applyContext(tx, { role: `system:${reason}` }, true);
      // Worker jobs may run longer than the API role default (10 s).
      await tx.$executeRaw`SELECT set_config('statement_timeout', ${String(timeoutMs)}, true)`;
      return fn(tx);
    },
    { timeout: timeoutMs },
  );
}
