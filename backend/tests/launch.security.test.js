/**
 * Launch-readiness security tests. External services (Postgres, Fabric) are
 * mocked — these verify the LOGIC of the security controls. Authentication runs
 * through the real session authenticator against a mocked auth_sessions table.
 */
import { describe, test, expect, vi, beforeEach } from 'vitest';
import { createRequire } from 'node:module';
import { installSessionStore } from './helpers/sessions.mjs';

const require = createRequire(import.meta.url);
const { mockModule, load } = require('./helpers/cjsMock.cjs');
process.env.MV_KEK = Buffer.alloc(32, 3).toString('base64');
delete process.env.REDIS_URL; // no cache: every lookup reads the (mocked) auth_sessions table

// ── Mocks ─────────────────────────────────────────────────────────────────────
const mockPrisma = {
  patient: { findFirst: vi.fn() },
  doctor: { findFirst: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
  consent: { findFirst: vi.fn(), findMany: vi.fn(), upsert: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
  invoice: { findUnique: vi.fn(), update: vi.fn() },
  user: { findFirst: vi.fn(), findMany: vi.fn() },
  fabricPendingQueue: { create: vi.fn(), findMany: vi.fn(), update: vi.fn() },
  appointment: { findUnique: vi.fn() },
  rating: { findUnique: vi.fn(), aggregate: vi.fn() },
  $transaction: vi.fn(),
};
mockModule('src/config/prisma', mockPrisma);
const sessions = installSessionStore(vi, mockPrisma);
mockModule('src/config/fabric', ({
  submitTransaction: vi.fn(),
  submitTransactionTo: vi.fn(),
  registerUser: vi.fn(),
  enrollUser: vi.fn(),
}));

const { authenticate, authorize } = load('src/middlewares/auth.middleware');
const { requireStepUp } = load('src/platform/auth/http.ts');
const { requireConsent } = load('src/middlewares/consent.middleware');

const mockRes = () => {
  const res = {};
  res.status = vi.fn(() => res);
  res.json = vi.fn(() => res);
  res.clearCookie = vi.fn(() => res);
  return res;
};
const mockReq = (headers = {}) => {
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return { headers: lower, get: (h) => lower[h.toLowerCase()] };
};
const run = async (headers) => {
  const req = mockReq(headers);
  const res = mockRes();
  const next = vi.fn();
  await authenticate(req, res, next);
  return { req, res, next, code: res.json.mock.calls[0]?.[0]?.error?.code };
};

beforeEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

// ── Sessions (brief §3.3, Phase 3 gate) ──────────────────────────────────────

describe('session authentication', () => {
  test('a live session authenticates; role comes from the session row', async () => {
    const { cookie } = sessions.cookieFor({ userId: 'U1', role: 'nurse' });
    const { req, next } = await run({ cookie });
    expect(next).toHaveBeenCalled();
    expect(req.actor).toMatchObject({ userId: 'U1', role: 'nurse' });
    expect(req.user).toMatchObject({ userId: 'U1', userType: 'staff', role: 'nurse' });
  });

  test('no cookie → 401; a Bearer token is not an alternative', async () => {
    const { res, next, code } = await run({ authorization: 'Bearer anything' });
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(401);
    expect(code).toBe('UNAUTHENTICATED');
  });

  test('a revoked (logged-out) session → 401', async () => {
    const { cookie } = sessions.cookieFor({ userId: 'U1', role: 'patient', revoked: true });
    const { res, next } = await run({ cookie });
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(401);
  });

  test('staff: locked at 5 min, server idle expiry at 15 min (fake timers)', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-03T08:00:00Z'));
    const { cookie, tokenHash } = sessions.cookieFor({ userId: 'S1', role: 'doctor', lastSeenAt: new Date() });

    vi.setSystemTime(new Date('2026-10-03T08:04:59Z'));
    expect((await run({ cookie, 'x-activity': 'background' })).next).toHaveBeenCalled();

    vi.setSystemTime(new Date('2026-10-03T08:05:00Z'));
    let r = await run({ cookie });
    expect(r.res.status).toHaveBeenCalledWith(423);
    expect(r.code).toBe('SESSION_LOCKED');

    vi.setSystemTime(new Date('2026-10-03T08:14:59Z'));
    expect((await run({ cookie })).code).toBe('SESSION_LOCKED');

    vi.setSystemTime(new Date('2026-10-03T08:15:00Z'));
    r = await run({ cookie });
    expect(r.res.status).toHaveBeenCalledWith(401);
    expect(r.code).toBe('SESSION_EXPIRED');
    expect(sessions.rows.get(tokenHash).revokedAt).toBeInstanceOf(Date);
    expect(sessions.rows.get(tokenHash).revokedReason).toBe('idle_timeout');
  });

  test('patients have no lock and a 30-minute idle expiry', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-03T08:00:00Z'));
    const { cookie } = sessions.cookieFor({ userId: 'P1', role: 'patient', idleMs: 30 * 60_000, lastSeenAt: new Date() });
    vi.setSystemTime(new Date('2026-10-03T08:20:00Z'));
    expect((await run({ cookie, 'x-activity': 'background' })).next).toHaveBeenCalled();
    vi.setSystemTime(new Date('2026-10-03T08:30:00Z'));
    expect((await run({ cookie })).code).toBe('SESSION_EXPIRED');
  });

  test('background polling never extends a session; real activity does', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-03T08:00:00Z'));
    const { cookie, tokenHash } = sessions.cookieFor({ userId: 'S2', role: 'receptionist', lastSeenAt: new Date() });
    vi.setSystemTime(new Date('2026-10-03T08:01:00Z'));
    await run({ cookie, 'x-activity': 'background' });
    expect(mockPrisma.authSession.update).not.toHaveBeenCalled();
    await run({ cookie });
    expect(mockPrisma.authSession.update).toHaveBeenCalledTimes(1);
    expect(sessions.rows.get(tokenHash).idleExpiresAt.toISOString()).toBe('2026-10-03T08:16:00.000Z');
  });

  test('a session that has not finished MFA cannot call the API', async () => {
    const { cookie } = sessions.cookieFor({ userId: 'A1', role: 'super_admin', stage: 'MFA_PENDING' });
    const r = await run({ cookie });
    expect(r.next).not.toHaveBeenCalled();
    expect(r.code).toBe('SIGN_IN_INCOMPLETE');
  });

  test('a deactivated account is refused and its session revoked', async () => {
    const { cookie, tokenHash } = sessions.cookieFor({ userId: 'GONE', role: 'pharmacist' });
    sessions.users.set('GONE', { email: null, isActive: false, isBlocked: false, deletedAt: null });
    const r = await run({ cookie });
    expect(r.res.status).toHaveBeenCalledWith(401);
    expect(sessions.rows.get(tokenHash).revokedReason).toBe('account_disabled');
  });

  test('database failure fails closed (error to the handler, never a plain next())', async () => {
    const { cookie } = sessions.cookieFor({ userId: 'U9', role: 'doctor' });
    mockPrisma.authSession.findUnique.mockRejectedValueOnce(new Error('db down'));
    const req = mockReq({ cookie });
    const next = vi.fn();
    await authenticate(req, mockRes(), next);
    expect(next).toHaveBeenCalledWith(expect.any(Error));
    expect(req.actor).toBeUndefined();
  });
});

describe('step-up (signing, prescribing, account changes)', () => {
  const stepUp = (stepUpAt) => {
    const res = mockRes();
    const next = vi.fn();
    requireStepUp({ actor: { session: { stepUpAt } } }, res, next);
    return { res, next };
  };
  test('required when never stepped up', () => {
    const { res, next } = stepUp(null);
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
  });
  test('valid for 5 minutes only', () => {
    expect(stepUp(Date.now() - 4 * 60_000).next).toHaveBeenCalled();
    expect(stepUp(Date.now() - 5 * 60_000 - 1).next).not.toHaveBeenCalled();
  });
});

describe('RBAC authorize', () => {
  test('blocks a role not in the allow-list', () => {
    const res = mockRes();
    const next = vi.fn();
    authorize('admin')({ user: { userType: 'patient' } }, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
  });

  test('allows a listed role', () => {
    const res = mockRes();
    const next = vi.fn();
    authorize('admin', 'doctor')({ user: { userType: 'doctor' } }, res, next);
    expect(next).toHaveBeenCalled();
  });
});

// ── Consent gate ─────────────────────────────────────────────────────────────

describe('requireConsent middleware', () => {
  const gate = requireConsent('patientId');

  test('patient can access their own records', async () => {
    mockPrisma.patient.findFirst.mockResolvedValue({ id: 'P1', uniquePatientId: 'PAT-X' });
    const req = { user: { userType: 'patient', userId: 'U1' }, params: { patientId: 'P1' }, body: {}, query: {} };
    const res = mockRes();
    const next = vi.fn();
    await gate(req, res, next);
    expect(next).toHaveBeenCalled();
  });

  test('patient cannot access another patient\'s records', async () => {
    mockPrisma.patient.findFirst.mockResolvedValue({ id: 'P1', uniquePatientId: 'PAT-X' });
    const req = { user: { userType: 'patient', userId: 'U1' }, params: { patientId: 'P-OTHER' }, body: {}, query: {} };
    const res = mockRes();
    const next = vi.fn();
    await gate(req, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
  });

  test('doctor without consent is blocked with CONSENT_REQUIRED', async () => {
    mockPrisma.doctor.findFirst.mockResolvedValue({ id: 'D1' });
    mockPrisma.consent.findFirst.mockResolvedValue(null);
    const req = { user: { userType: 'doctor', userId: 'UD1' }, params: { patientId: 'P1' }, body: {}, query: {} };
    const res = mockRes();
    const next = vi.fn();
    await gate(req, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'CONSENT_REQUIRED' }));
  });

  test('doctor with active consent is allowed and consent attached', async () => {
    mockPrisma.doctor.findFirst.mockResolvedValue({ id: 'D1' });
    mockPrisma.consent.findFirst.mockResolvedValue({ id: 'C1', status: 'active' });
    const req = { user: { userType: 'doctor', userId: 'UD1' }, params: { patientId: 'P1' }, body: {}, query: {} };
    const res = mockRes();
    const next = vi.fn();
    await gate(req, res, next);
    expect(next).toHaveBeenCalled();
    expect(req.consent).toEqual({ id: 'C1', status: 'active' });
  });

  test('fails CLOSED when the consent lookup errors', async () => {
    mockPrisma.doctor.findFirst.mockRejectedValue(new Error('db down'));
    const req = { user: { userType: 'doctor', userId: 'UD1' }, params: { patientId: 'P1' }, body: {}, query: {} };
    const res = mockRes();
    const next = vi.fn();
    await gate(req, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(500);
  });
});

// ── Fabric pending queue backoff ─────────────────────────────────────────────

describe('Fabric queue retry with backoff', () => {
  const { retryPending } = load('src/services/fabricQueue.service');
  const { submitTransactionTo: submitTransaction } = load('src/config/fabric');

  test('skips items still inside their backoff window', async () => {
    mockPrisma.fabricPendingQueue.findMany.mockResolvedValue([
      { id: 'Q1', retryCount: 2, lastAttemptedAt: new Date(Date.now() - 10_000), functionName: 'f', args: [] },
    ]);
    await retryPending();
    // retryCount 2 → wait 120s; only 10s elapsed → no attempt
    expect(submitTransaction).not.toHaveBeenCalled();
  });

  test('retries items whose backoff has elapsed and completes on success', async () => {
    mockPrisma.fabricPendingQueue.findMany.mockResolvedValue([
      { id: 'Q2', retryCount: 0, lastAttemptedAt: new Date(Date.now() - 31_000), functionName: 'f', args: [] },
    ]);
    submitTransaction.mockResolvedValue('tx123');
    await retryPending();
    expect(submitTransaction).toHaveBeenCalled();
    expect(mockPrisma.fabricPendingQueue.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: 'completed' } })
    );
  });

  test('marks failed and alerts admins after the 5th failure', async () => {
    mockPrisma.fabricPendingQueue.findMany.mockResolvedValue([
      { id: 'Q3', retryCount: 4, lastAttemptedAt: new Date(Date.now() - 500_000), functionName: 'f', args: [] },
    ]);
    submitTransaction.mockRejectedValue(new Error('peer down'));
    mockPrisma.user.findMany.mockResolvedValue([{ userId: 'ADM1', email: 'a@x.com' }]);
    await retryPending();
    expect(mockPrisma.fabricPendingQueue.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'failed', retryCount: 5 }) })
    );
    // Admin alert queried active platform admins
    expect(mockPrisma.user.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { role: { in: ['platform_admin', 'super_admin'] }, isActive: true } })
    );
  });
});
