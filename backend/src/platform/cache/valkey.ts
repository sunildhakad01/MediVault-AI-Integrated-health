// Shared Valkey client. Connects at startup and fails fast while down: callers
// treat it as an optimisation and fall back to PostgreSQL — never fail open.
import { Redis } from 'ioredis';
import logger from '../../utils/logger.util.js';

let client: Redis | null = null;
let hadOutage = false;
const reconnectHooks: Array<(c: Redis) => Promise<void>> = [];

export function valkey(): Redis | null {
  if (!process.env.REDIS_URL) return null;
  if (!client) {
    client = new Redis(process.env.REDIS_URL, {
      lazyConnect: false,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      connectTimeout: 2000,
      commandTimeout: 500,
      retryStrategy: (times) => Math.min(times * 200, 5000),
    });
    client.on('error', () => {
      hadOutage = true;
    });
    client.on('ready', () => {
      if (!hadOutage || !client) return;
      hadOutage = false;
      // Entries written before the outage may be stale (e.g. a session revoked
      // while the cache was unreachable): let every hook clear its keyspace.
      for (const hook of reconnectHooks)
        hook(client).catch((err: Error) => logger.warn(`valkey reconnect hook failed: ${err.message}`));
    });
  }
  return client;
}

/** True when commands can be sent right now. */
export function valkeyReady(): boolean {
  return client?.status === 'ready';
}

/** Registers a cleanup to run when Valkey comes back after an outage. */
export function onValkeyRecovered(hook: (c: Redis) => Promise<void>): void {
  reconnectHooks.push(hook);
}

/** Deletes every key with a prefix (SCAN, never KEYS). */
export async function deleteByPrefix(c: Redis, prefix: string): Promise<void> {
  let cursor = '0';
  do {
    const [next, keys] = await c.scan(cursor, 'MATCH', `${prefix}*`, 'COUNT', 500);
    if (keys.length) await c.del(...keys);
    cursor = next;
  } while (cursor !== '0');
}

export async function closeValkey(): Promise<void> {
  if (client) await client.quit().catch((err: Error) => logger.warn(`valkey quit failed: ${err.message}`));
  client = null;
}
