// One database transaction per request (brief §3.4, Phase 4 exit criterion).
// The policy layer opens a transaction carrying the RLS context and runs the
// handler inside AsyncLocalStorage; the shared Prisma client (config/prisma.js)
// is a proxy that sends every query issued inside that scope to the request's
// transaction. Legacy handlers therefore keep calling `prisma.x.y()` but read and
// write only what RLS allows for the actor, and the access-audit row commits or
// rolls back together with the data it describes.
import { AsyncLocalStorage } from 'node:async_hooks';
import type { Prisma } from '@prisma/client';

type Tx = Prisma.TransactionClient;

interface Scope {
  tx: Tx;
  /** Set once the transaction has finished; late queries fall back to the base client. */
  closed: boolean;
}

const als = new AsyncLocalStorage<Scope>();

/** The open request transaction, if the caller runs inside one. */
export function currentTx(): Tx | null {
  const s = als.getStore();
  return s && !s.closed ? s.tx : null;
}

/** Runs `fn` with `tx` as the ambient transaction for the shared client. */
export async function runInTx<T>(tx: Tx, fn: () => Promise<T>): Promise<T> {
  const scope: Scope = { tx, closed: false };
  try {
    return await als.run(scope, fn);
  } finally {
    scope.closed = true;
  }
}

/**
 * Runs `fn` outside any request transaction. For side effects that must not be
 * rolled back with the request or outlive it (notifications, outbound queues):
 * fire-and-forget work started in a handler would otherwise hit a closed
 * transaction after commit.
 */
export function outsideRequestTx<T>(fn: () => T): T {
  return als.exit(fn);
}

/**
 * Wraps a Prisma client so model calls, raw queries and nested `$transaction`
 * calls use the ambient request transaction when there is one.
 */
export function ambientClient<C extends object>(base: C): C {
  return new Proxy(base, {
    get(target, prop) {
      // The underlying client, for platform code that must not join the request transaction.
      if (prop === '$unscoped') return target;
      const tx = currentTx() as unknown as Record<PropertyKey, unknown> | null;
      if (tx) {
        if (prop === '$transaction') {
          // Already inside a transaction: run the callback / batch in it.
          return (arg: unknown) =>
            typeof arg === 'function' ? (arg as (t: unknown) => unknown)(tx) : Promise.all(arg as Promise<unknown>[]);
        }
        if (prop === '$withContext') {
          return (_ctx: unknown, fn: (t: unknown) => unknown) => fn(tx);
        }
        if (typeof prop === 'string' && !prop.startsWith('$on') && prop in tx) {
          return tx[prop];
        }
      }
      return Reflect.get(target, prop);
    },
  });
}
