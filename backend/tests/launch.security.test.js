/**
 * Launch-readiness security tests. All external services (Postgres, Redis,
 * Fabric) are mocked — these verify the LOGIC of the security controls.
 */
import { describe, test, expect, vi, beforeEach } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { mockModule, load } = require('./helpers/cjsMock.cjs');
process.env.JWT_SECRET = 'unit-test-secret-0123456789abcdef0123456789';
process.env.JWT_EXPIRES_IN = '15m';

// ── Mocks ─────────────────────────────────────────────────────────────────────
const mockRedisStore = new Map();
mockModule('src/config/redis', ({
  getRedisClient: () => ({
    set: vi.fn(async (k, v) => { mockRedisStore.set(k, v); }),
    get: vi.fn(async (k) => mockRedisStore.get(k) ?? null),
    incr: vi.fn(async () => 1),
    expire: vi.fn(async () => 1),
  }),
}));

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
mockModule('src/config/fabric', ({
  submitTransaction: vi.fn(),
  submitTransactionTo: vi.fn(),
  registerUser: vi.fn(),
  enrollUser: vi.fn(),
}));

const { generateToken } = load('src/utils/jwt.util');
const { blacklistToken, isTokenBlacklisted } = load('src/utils/tokenBlacklist.util');
const { authenticate, authorize } = load('src/middlewares/auth.middleware');
const { requireConsent } = load('src/middlewares/consent.middleware');

const jwt = require('jsonwebtoken');

const mockRes = () => {
  const res = {};
  res.status = vi.fn(() => res);
  res.json = vi.fn(() => res);
  return res;
};

beforeEach(() => {
  mockRedisStore.clear();
  vi.clearAllMocks();
});

// ── JWT + revocation ─────────────────────────────────────────────────────────

describe('JWT access tokens', () => {
  test('are issued with a jti and 15-minute expiry', () => {
    const token = generateToken({ userId: 'U1', userType: 'patient' });
    const decoded = jwt.decode(token);
    expect(decoded.jti).toBeDefined();
    expect(decoded.exp - decoded.iat).toBe(15 * 60);
  });

  test('authenticate rejects a blacklisted (logged-out) token', async () => {
    const token = generateToken({ userId: 'U1', userType: 'patient' });
    const decoded = jwt.decode(token);
    await blacklistToken(decoded, token);
    expect(await isTokenBlacklisted(decoded, token)).toBe(true);

    const req = { headers: { authorization: `Bearer ${token}` } };
    const res = mockRes();
    const next = vi.fn();
    await authenticate(req, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'Token has been revoked' })
    );
  });

  test('authenticate accepts a valid, non-revoked token', async () => {
    const token = generateToken({ userId: 'U1', userType: 'patient' });
    const req = { headers: { authorization: `Bearer ${token}` } };
    const res = mockRes();
    const next = vi.fn();
    await authenticate(req, res, next);
    expect(next).toHaveBeenCalled();
    expect(req.user.userId).toBe('U1');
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
    // Admin alert queried active admins
    expect(mockPrisma.user.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userType: 'admin', isActive: true } })
    );
  });
});
