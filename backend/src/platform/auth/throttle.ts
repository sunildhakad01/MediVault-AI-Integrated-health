// Sign-in throttling (brief Phase 3): per-IP and per-identifier windows plus
// an exponential account back-off stored on the user row. Unknown identifiers
// are throttled exactly like real ones so responses never reveal which exist.
import type { PrismaClient } from '@prisma/client';
import { keyedHash } from '../crypto/secretbox.ts';
import { valkey, valkeyReady } from '../cache/valkey.ts';
import { logger } from '../log/logger.ts';
import { authFailures } from '../metrics.ts';

const WINDOW_S = 15 * 60;
const PER_IDENTIFIER = () => Number(process.env.RATE_LIMIT_LOGIN_ATTEMPTS) || 5;
const PER_IP = 50;
/** Failures before the account back-off starts; then 1, 2, 4 … 60 minutes. */
const FREE_FAILURES = 5;
const MAX_LOCK_MIN = 60;

// In-process fallback so throttling still applies while Valkey is down.
const local = new Map<string, { count: number; resetAt: number }>();

async function bump(key: string): Promise<number> {
  const c = valkey();
  if (c && valkeyReady()) {
    try {
      const n = await c.incr(key);
      if (n === 1) await c.expire(key, WINDOW_S);
      return n;
    } catch {
      // fall through to the local window
    }
  }
  const now = Date.now();
  const entry = local.get(key);
  if (!entry || entry.resetAt <= now) {
    if (local.size > 50_000) local.clear();
    local.set(key, { count: 1, resetAt: now + WINDOW_S * 1000 });
    return 1;
  }
  entry.count += 1;
  return entry.count;
}

async function peek(key: string): Promise<number> {
  const c = valkey();
  if (c && valkeyReady()) {
    try {
      return Number((await c.get(key)) ?? 0);
    } catch {
      // fall through
    }
  }
  const entry = local.get(key);
  return entry && entry.resetAt > Date.now() ? entry.count : 0;
}

async function clear(key: string): Promise<void> {
  local.delete(key);
  const c = valkey();
  // A failed delete only leaves the window to expire (fails closed).
  if (c && valkeyReady())
    await c.del(key).catch((err: Error) => logger.warn(`throttle reset not stored in valkey: ${err.message}`));
}

const idKey = (identifier: string) => `rl:login:id:${keyedHash('throttle', identifier.trim().toLowerCase())}`;
const ipKey = (ip: string) => `rl:login:ip:${ip}`;

/** True when this attempt must be refused before any credential is checked. */
export async function loginBlocked(identifier: string, ip: string): Promise<boolean> {
  const [byId, byIp] = await Promise.all([peek(idKey(identifier)), peek(ipKey(ip))]);
  // Same threshold as the account back-off, so unknown and real identifiers look alike.
  return byId >= PER_IDENTIFIER() || byIp >= PER_IP;
}

export async function recordLoginFailure(
  db: PrismaClient,
  identifier: string,
  ip: string,
  userId: string | null,
): Promise<void> {
  await Promise.all([bump(idKey(identifier)), bump(ipKey(ip))]);
  authFailures.inc({ reason: userId ? 'wrong_secret' : 'unknown_account' });
  if (!userId) return;
  const user = await db.user.update({
    where: { userId },
    data: { failedLoginAttempts: { increment: 1 } },
    select: { failedLoginAttempts: true },
  });
  const over = user.failedLoginAttempts - FREE_FAILURES;
  if (over >= 0) {
    const minutes = Math.min(2 ** over, MAX_LOCK_MIN);
    await db.user.update({ where: { userId }, data: { lockedUntil: new Date(Date.now() + minutes * 60_000) } });
  }
}

export async function recordLoginSuccess(
  db: PrismaClient,
  identifier: string,
  userId: string,
  ip: string | null,
): Promise<void> {
  await clear(idKey(identifier));
  await db.user.update({
    where: { userId },
    data: { failedLoginAttempts: 0, lockedUntil: null, lastLoginAt: new Date(), lastLoginIP: ip },
  });
}

/** Generic attempt limiter for OTP / unlock / step-up endpoints. */
export async function attemptAllowed(scope: string, subject: string, max: number): Promise<boolean> {
  return (await bump(`rl:${scope}:${keyedHash('throttle', subject)}`)) <= max;
}
