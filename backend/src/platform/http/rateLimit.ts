// Rate limiting on Valkey (brief §6 Phase 5.9, B-34): a global default plus
// stricter tiers. Counters are shared by every API replica. If Valkey is
// unreachable the in-process limiter of the same tier takes over, so limits
// keep applying (per replica) instead of switching off.
import { rateLimit, type Options, type RateLimitRequestHandler } from 'express-rate-limit';
import { RedisStore, type RedisReply } from 'rate-limit-redis';
import type { NextFunction, Request, Response } from 'express';
import { valkey, valkeyReady } from '../cache/valkey.ts';
import { readCookie, SESSION_COOKIE } from '../auth/http.ts';
import { hashToken } from '../auth/sessions.ts';
import { sendError } from './errors.ts';

export type Tier = 'ip' | 'default' | 'auth' | 'otp' | 'search' | 'ai' | 'upload' | 'export';

const TIERS: Record<Tier, { windowMs: number; limit: number }> = {
  /** Per-address ceiling: many staff share one hospital NAT, so it sits well above `default`. */
  ip: { windowMs: 60_000, limit: 3000 },
  default: { windowMs: 60_000, limit: 300 },
  auth: { windowMs: 15 * 60_000, limit: 30 },
  otp: { windowMs: 60 * 60_000, limit: 10 },
  search: { windowMs: 60_000, limit: 60 },
  ai: { windowMs: 60_000, limit: 20 },
  upload: { windowMs: 10 * 60_000, limit: 20 },
  export: { windowMs: 60 * 60_000, limit: 10 },
};

const ipKey = (req: Request) => `ip:${req.ip ?? 'unknown'}`;

/**
 * Signed-in users are limited per account. Before authentication (the global
 * default runs ahead of the routers) the session cookie stands in for the account;
 * anonymous callers are limited per IP. Made-up cookies only reach the `ip` ceiling.
 */
function keyFor(req: Request): string {
  if (req.actor?.userId) return `u:${req.actor.userId}`;
  const token = readCookie(req, SESSION_COOKIE);
  return token && token.length <= 100 ? `s:${hashToken(token)}` : ipKey(req);
}

function build(tier: Tier): RequestHandler2 {
  const { windowMs, limit } = TIERS[tier];
  const common: Partial<Options> = {
    windowMs,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: tier === 'ip' ? ipKey : keyFor,
    handler: (_req, res) => sendError(res, 429, 'RATE_LIMITED', 'Too many requests. Please wait and try again.'),
    validate: { ip: false },
  };
  const local = rateLimit(common);
  // The store loads its scripts on construction, so it is built only once Valkey is up.
  let shared: RateLimitRequestHandler | null = null;
  const sharedLimiter = () => {
    const client = valkey();
    if (!client || !valkeyReady()) return null;
    shared ??= rateLimit({
      ...common,
      store: new RedisStore({
        prefix: `rl:${tier}:`,
        sendCommand: (command: string, ...args: string[]) => client.call(command, ...args) as Promise<RedisReply>,
      }),
      passOnStoreError: false,
    });
    return shared;
  };
  return (req, res, next) => {
    const s = sharedLimiter();
    if (!s) return local(req, res, next);
    return s(req, res, (err?: unknown) => (err ? local(req, res, next) : next()));
  };
}

type RequestHandler2 = (req: Request, res: Response, next: NextFunction) => unknown;

const cache = new Map<Tier, RequestHandler2>();

/** The limiter for a tier (built once; disabled when MV_RATE_LIMITS=off in tests). */
export function limiter(tier: Tier): RequestHandler2 {
  if (process.env.MV_RATE_LIMITS === 'off') return (_req, _res, next) => next();
  let h = cache.get(tier);
  if (!h) {
    h = build(tier);
    cache.set(tier, h);
  }
  return h;
}
