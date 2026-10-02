// Drives the REAL session authenticator (platform/auth/http.ts) in unit tests:
// sessions live in an in-memory stand-in for the auth_sessions table, so route
// tests exercise the same cookie → session → actor path as production.
import { createHash, randomBytes } from 'node:crypto';
import { csrfFor } from '../../src/platform/auth/http.ts';

const hash = (t) => createHash('sha256').update(t).digest('hex');

export function installSessionStore(vi, mockPrisma) {
  const rows = new Map();
  const users = new Map();
  mockPrisma.authSession = {
    findUnique: vi.fn(async ({ where }) => rows.get(where.tokenHash) ?? null),
    update: vi.fn(async ({ where, data }) => {
      const row = [...rows.values()].find((r) => r.id === where.id);
      Object.assign(row, data);
      return row;
    }),
    updateMany: vi.fn(async ({ where, data }) => {
      const row = [...rows.values()].find((r) => r.id === where.id && !r.revokedAt);
      if (!row) return { count: 0 };
      Object.assign(row, data);
      return { count: 1 };
    }),
  };
  mockPrisma.user = mockPrisma.user ?? {};
  mockPrisma.user.findUnique = vi.fn(async ({ where }) => users.get(where.userId) ?? null);

  /** Creates a session and returns the Cookie header value for it. */
  function cookieFor({ userId, role, stage = 'ACTIVE', idleMs = 15 * 60_000, lastSeenAt = new Date(), activeHospitalId = null, revoked = false }) {
    const token = randomBytes(32).toString('base64url');
    const now = Date.now();
    rows.set(hash(token), {
      id: `S-${rows.size + 1}`,
      tokenHash: hash(token),
      userId,
      role,
      stage,
      activeHospitalId,
      deviceId: null,
      createdAt: new Date(now - 60_000),
      lastSeenAt,
      idleExpiresAt: new Date(lastSeenAt.getTime() + idleMs),
      absoluteExpiresAt: new Date(now + 3_600_000),
      stepUpAt: null,
      mfaVerifiedAt: null,
      revokedAt: revoked ? new Date() : null,
    });
    if (!users.has(userId)) users.set(userId, { email: `${userId}@test.invalid`, isActive: true, isBlocked: false, deletedAt: null });
    return { cookie: `__Host-mv_sid=${token}`, csrf: csrfFor(hash(token)), token, tokenHash: hash(token) };
  }

  /** Request headers a browser would send for this session (cookie + CSRF echo). */
  const headersFor = (opts) => {
    const s = cookieFor(opts);
    return { Cookie: s.cookie, 'X-CSRF-Token': s.csrf };
  };

  return { cookieFor, headersFor, rows, users };
}
