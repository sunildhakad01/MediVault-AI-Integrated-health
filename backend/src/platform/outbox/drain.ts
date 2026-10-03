// One drain pass of the outbox (worker job `outbox.drain`). Claims (leases) due
// events in one short transaction, then delivers each in its own system-context
// transaction, so one failing event never blocks or rolls back the others.
import type { PrismaClient } from '@prisma/client';
import logger from '../../utils/logger.util.js';
import { withSystemContext } from '../db/system.ts';
import { runInTx } from '../db/requestTx.ts';
import { claim, markDone, markFailed } from './outbox.ts';
import { deliver } from './deliver.ts';

const BATCH = 25;

/** Returns how many events were delivered and how many failed in this pass. */
export async function drainOutbox(db: PrismaClient, shouldStop: () => boolean = () => false) {
  let delivered = 0;
  let failed = 0;
  for (;;) {
    const batch = await withSystemContext(db, 'outbox.claim', (tx) => claim(tx, BATCH), 15_000);
    for (const e of batch) {
      try {
        await withSystemContext(
          db,
          'outbox.deliver',
          (tx) => runInTx(tx, () => deliver(tx as PrismaClient, e)),
          60_000,
        );
        await markDone(db, e.id);
        delivered++;
      } catch (err) {
        failed++;
        logger.warn(`[outbox] event ${e.id} (${e.topic}) attempt ${e.attempts} failed: ${(err as Error).message}`);
        await markFailed(db, e, (err as Error).message ?? 'failed');
      }
    }
    if (batch.length < BATCH || shouldStop()) return { delivered, failed };
  }
}
