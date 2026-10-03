// Opaque server-side sessions (brief §3.3). PostgreSQL `auth_sessions` is the
// source of truth; Valkey is a 60-second read-through cache that is deleted on
// every write and flushed after an outage. A cache miss or a Valkey failure
// always falls back to the database — never to "allow".
import { createHash, randomBytes } from 'node:crypto';
import type { PrismaClient, Role, SessionStage } from '@prisma/client';
import { deleteByPrefix, onValkeyRecovered, valkey, valkeyReady } from '../cache/valkey.ts';
import { stepUpMs, timeoutsFor } from './policy.ts';

const CACHE_PREFIX = 'sess:';
const CACHE_TTL_S = 60;
/** lastSeenAt is written at most every 30 s per session (keeps the 5-minute lock accurate). */
const TOUCH_EVERY_MS = 30_000;

export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

export interface SessionView {
  id: string;
  tokenHash: string;
  userId: string;
  role: Role;
  stage: SessionStage;
  activeHospitalId: string | null;
  deviceId: string | null;
  createdAt: number;
  lastSeenAt: number;
  idleExpiresAt: number;
  absoluteExpiresAt: number;
  stepUpAt: number | null;
  mfaVerifiedAt: number | null;
  revokedAt: number | null;
}

type Row = {
  id: string;
  tokenHash: string;
  userId: string;
  role: Role;
  stage: SessionStage;
  activeHospitalId: string | null;
  deviceId: string | null;
  createdAt: Date;
  lastSeenAt: Date;
  idleExpiresAt: Date;
  absoluteExpiresAt: Date;
  stepUpAt: Date | null;
  mfaVerifiedAt: Date | null;
  revokedAt: Date | null;
};

const ms = (d: Date | null) => (d ? d.getTime() : null);
const toView = (r: Row): SessionView => ({
  id: r.id,
  tokenHash: r.tokenHash,
  userId: r.userId,
  role: r.role,
  stage: r.stage,
  activeHospitalId: r.activeHospitalId,
  deviceId: r.deviceId,
  createdAt: r.createdAt.getTime(),
  lastSeenAt: r.lastSeenAt.getTime(),
  idleExpiresAt: r.idleExpiresAt.getTime(),
  absoluteExpiresAt: r.absoluteExpiresAt.getTime(),
  stepUpAt: ms(r.stepUpAt),
  mfaVerifiedAt: ms(r.mfaVerifiedAt),
  revokedAt: ms(r.revokedAt),
});

const SELECT = {
  id: true,
  tokenHash: true,
  userId: true,
  role: true,
  stage: true,
  activeHospitalId: true,
  deviceId: true,
  createdAt: true,
  lastSeenAt: true,
  idleExpiresAt: true,
  absoluteExpiresAt: true,
  stepUpAt: true,
  mfaVerifiedAt: true,
  revokedAt: true,
} as const;

// ── cache ────────────────────────────────────────────────────────────────────

// Any failed cache command (timeout, stalled server, network partition) makes
// the cache untrusted on this replica: it is bypassed until the whole session
// keyspace has been flushed, because a delete issued during the failure (e.g.
// a logout) may not have landed. A background retry flushes as soon as Valkey
// answers again, so other replicas cannot read a stale entry for long either.
let untrusted = false;
let flushTimer: NodeJS.Timeout | null = null;

function distrust(): void {
  untrusted = true;
  if (flushTimer) return;
  flushTimer = setInterval(() => {
    void usableCache();
  }, 1000);
  flushTimer.unref();
}

async function usableCache() {
  const c = valkey();
  if (!c) return null;
  if (!valkeyReady()) {
    distrust();
    return null;
  }
  if (untrusted) {
    try {
      await deleteByPrefix(c, CACHE_PREFIX);
    } catch {
      return null;
    }
    untrusted = false;
    if (flushTimer) clearInterval(flushTimer);
    flushTimer = null;
  }
  return c;
}

// If the flush fails the cache stays untrusted (bypassed) until a later flush succeeds.
onValkeyRecovered((c) =>
  deleteByPrefix(c, CACHE_PREFIX).catch((err: unknown) => {
    distrust();
    throw err;
  }),
);

async function cacheGet(tokenHash: string): Promise<SessionView | null> {
  const c = await usableCache();
  if (!c) return null;
  try {
    const raw = await c.get(CACHE_PREFIX + tokenHash);
    return raw ? (JSON.parse(raw) as SessionView) : null;
  } catch {
    distrust();
    return null;
  }
}

async function cachePut(view: SessionView): Promise<void> {
  const c = await usableCache();
  if (!c) return;
  await c.set(CACHE_PREFIX + view.tokenHash, JSON.stringify(view), 'EX', CACHE_TTL_S).catch(distrust);
}

async function cacheDrop(...tokenHashes: string[]): Promise<void> {
  const c = valkey();
  if (!c || !tokenHashes.length) return;
  await c.del(...tokenHashes.map((h) => CACHE_PREFIX + h)).catch(distrust);
}

// ── lifecycle ────────────────────────────────────────────────────────────────

export interface NewSession {
  userId: string;
  role: Role;
  stage: SessionStage;
  ip?: string | null;
  userAgent?: string | null;
  deviceId?: string | null;
  activeHospitalId?: string | null;
  mfaVerified?: boolean;
  /** The credentials were just presented: counts as a step-up. */
  stepUp?: boolean;
}

/** A session in a pre-ACTIVE stage lives only long enough to finish sign-in. */
const PENDING_TTL_MS = 10 * 60_000;

export async function createSession(db: PrismaClient, s: NewSession): Promise<{ token: string; session: SessionView }> {
  const token = randomBytes(32).toString('base64url');
  const now = Date.now();
  const t = timeoutsFor(s.role);
  const absolute = s.stage === 'ACTIVE' ? now + t.absoluteMs : now + PENDING_TTL_MS;
  const row = await db.authSession.create({
    data: {
      tokenHash: hashToken(token),
      userId: s.userId,
      role: s.role,
      stage: s.stage,
      ip: s.ip ?? null,
      userAgentHash: s.userAgent ? hashToken(s.userAgent) : null,
      deviceId: s.deviceId ?? null,
      activeHospitalId: s.activeHospitalId ?? null,
      idleExpiresAt: new Date(Math.min(now + (s.stage === 'ACTIVE' ? t.idleMs : PENDING_TTL_MS), absolute)),
      absoluteExpiresAt: new Date(absolute),
      mfaVerifiedAt: s.mfaVerified ? new Date(now) : null,
      stepUpAt: s.stepUp ? new Date(now) : null,
    },
    select: SELECT,
  });
  return { token, session: toView(row) };
}

export type Resolution =
  | { ok: true; session: SessionView; locked: boolean }
  | { ok: false; reason: 'missing' | 'revoked' | 'idle' | 'absolute' };

/**
 * Looks a token up and applies the timeout policy. `touch` is false for
 * background polling (`X-Activity: background`) so polling never keeps an
 * unattended session alive.
 */
export async function resolveSession(db: PrismaClient, token: string | undefined, touch = true): Promise<Resolution> {
  if (!token || token.length > 100) return { ok: false, reason: 'missing' };
  const tokenHash = hashToken(token);
  let view = await cacheGet(tokenHash);
  if (!view) {
    const row = await db.authSession.findUnique({ where: { tokenHash }, select: SELECT });
    if (!row) return { ok: false, reason: 'missing' };
    view = toView(row);
    await cachePut(view);
  }
  if (view.revokedAt) return { ok: false, reason: 'revoked' };
  const now = Date.now();
  if (now >= view.absoluteExpiresAt) {
    await revokeSession(db, view, 'absolute_timeout');
    return { ok: false, reason: 'absolute' };
  }
  if (now >= view.idleExpiresAt) {
    await revokeSession(db, view, 'idle_timeout');
    return { ok: false, reason: 'idle' };
  }
  const { lockMs, idleMs } = timeoutsFor(view.role);
  const locked = view.stage === 'ACTIVE' && lockMs !== null && now - view.lastSeenAt >= lockMs;
  // A locked session is not touched: only an unlock resets the clock.
  if (touch && !locked && view.stage === 'ACTIVE' && now - view.lastSeenAt >= TOUCH_EVERY_MS) {
    const idleExpiresAt = Math.min(now + idleMs, view.absoluteExpiresAt);
    await db.authSession.update({
      where: { id: view.id },
      data: { lastSeenAt: new Date(now), idleExpiresAt: new Date(idleExpiresAt) },
    });
    view = { ...view, lastSeenAt: now, idleExpiresAt };
    await cachePut(view);
  }
  return { ok: true, session: view, locked };
}

async function write(db: PrismaClient, view: SessionView, data: Record<string, unknown>): Promise<SessionView> {
  const row = await db.authSession.update({ where: { id: view.id }, data, select: SELECT });
  await cacheDrop(view.tokenHash);
  return toView(row);
}

export async function revokeSession(
  db: PrismaClient,
  view: Pick<SessionView, 'id' | 'tokenHash'>,
  reason: string,
): Promise<void> {
  await db.authSession.updateMany({
    where: { id: view.id, revokedAt: null },
    data: { revokedAt: new Date(), revokedReason: reason },
  });
  await cacheDrop(view.tokenHash);
}

/** Revokes every live session of a user (optionally keeping one). Returns the count. */
export async function revokeAllForUser(
  db: PrismaClient,
  userId: string,
  reason: string,
  keepSessionId?: string,
): Promise<number> {
  const live = await db.authSession.findMany({
    where: { userId, revokedAt: null, ...(keepSessionId && { id: { not: keepSessionId } }) },
    select: { id: true, tokenHash: true },
  });
  if (!live.length) return 0;
  await db.authSession.updateMany({
    where: { id: { in: live.map((s) => s.id) }, revokedAt: null },
    data: { revokedAt: new Date(), revokedReason: reason },
  });
  await cacheDrop(...live.map((s) => s.tokenHash));
  return live.length;
}

/**
 * Issues a fresh token for the same session (sign-in stage changes, step-up,
 * hospital switch) so a token observed before a privilege change is useless.
 */
export async function rotateSession(
  db: PrismaClient,
  view: SessionView,
  changes: {
    stage?: SessionStage;
    mfaVerified?: boolean;
    stepUp?: boolean;
    activeHospitalId?: string | null;
    deviceId?: string | null;
  } = {},
): Promise<{ token: string; session: SessionView }> {
  const token = randomBytes(32).toString('base64url');
  const now = Date.now();
  const data: Record<string, unknown> = { tokenHash: hashToken(token) };
  if (changes.stage && changes.stage !== view.stage) {
    data.stage = changes.stage;
    if (changes.stage === 'ACTIVE') {
      // The real lifetime starts when sign-in completes.
      const t = timeoutsFor(view.role);
      const absolute = now + t.absoluteMs;
      data.absoluteExpiresAt = new Date(absolute);
      data.idleExpiresAt = new Date(Math.min(now + t.idleMs, absolute));
      data.lastSeenAt = new Date(now);
    }
  }
  if (changes.mfaVerified) data.mfaVerifiedAt = new Date(now);
  if (changes.stepUp) data.stepUpAt = new Date(now);
  if (changes.activeHospitalId !== undefined) data.activeHospitalId = changes.activeHospitalId;
  if (changes.deviceId !== undefined) data.deviceId = changes.deviceId;
  const session = await write(db, view, data);
  return { token, session };
}

/** Clears the staff idle lock after the session PIN / password was re-entered. */
export async function unlockSession(db: PrismaClient, view: SessionView): Promise<SessionView> {
  const now = Date.now();
  const { idleMs } = timeoutsFor(view.role);
  return write(db, view, {
    lastSeenAt: new Date(now),
    unlockedAt: new Date(now),
    idleExpiresAt: new Date(Math.min(now + idleMs, view.absoluteExpiresAt)),
  });
}

export const hasRecentStepUp = (view: SessionView) => view.stepUpAt !== null && Date.now() - view.stepUpAt < stepUpMs();

export async function listSessions(db: PrismaClient, userId: string) {
  return db.authSession.findMany({
    where: { userId, revokedAt: null, stage: 'ACTIVE', absoluteExpiresAt: { gt: new Date() } },
    select: { id: true, createdAt: true, lastSeenAt: true, ip: true, device: { select: { label: true } } },
    orderBy: { lastSeenAt: 'desc' },
  });
}
