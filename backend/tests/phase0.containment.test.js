/**
 * Phase 0 containment — gate tests (brief §6 Phase 0, Gate 0).
 * External services are mocked; these drive the real Express app over HTTP.
 */
import { describe, test, expect, vi, beforeEach } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { mockModule, load } = require('./helpers/cjsMock.cjs');
const { installSessionStore } = await import('./helpers/sessions.mjs');
process.env.MV_KEK = Buffer.alloc(32, 3).toString('base64');
delete process.env.REDIS_URL; // session cache off: every lookup goes to the (mocked) table

const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const mockPrisma = {
  hospital: { findMany: vi.fn(), findUnique: vi.fn() },
  doctor: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn() },
  hospitalStaff: { findMany: vi.fn() },
  hospitalMembership: { findMany: vi.fn(async () => []) },
  patient: { findFirst: vi.fn(), create: vi.fn() },
  ward: { findMany: vi.fn() },
  user: { findFirst: vi.fn(), findMany: vi.fn(async () => []) },
  otpLog: { count: vi.fn(async () => 0), create: vi.fn() },
  specialization: { count: vi.fn(async () => 1), findMany: vi.fn(async () => []) },
  systemConfig: { findUnique: vi.fn(async () => ({})) },
};
mockModule('src/config/prisma', mockPrisma);
const sessions = installSessionStore(vi, mockPrisma);
mockModule('src/config/fabric', ({
  submitTransaction: vi.fn(), submitTransactionTo: vi.fn(), registerUser: vi.fn(), enrollUser: vi.fn(),
}));
const mockNotifications = mockModule('src/services/notification.service', {
  sendEmail: vi.fn(async () => {}),
  sendSMS: vi.fn(async () => {}),
  notify: vi.fn(async () => {}),
  createNotification: vi.fn(async () => {}),
});

const request = require('supertest');
const app = load('src/app');
const { validateEnv } = load('src/platform/config/index.ts');
const findSecretProblems = (env) => validateEnv(env).problems;

// A real session for this user/role; the cookie is what the browser would send.
const as = (userId, role) => sessions.headersFor({ userId, role });
const forgedAdminSession = Buffer.from(JSON.stringify({ role: 'admin', email: 'x@y.z' })).toString('base64');

beforeEach(() => vi.clearAllMocks());

describe('B-01 public registration creates patients only', () => {
  test.each(['role', 'userType', 'hospitalId'])('registration rejects a %s field (strict schema)', async (field) => {
    const res = await request(app)
      .post('/api/v1/auth/register/complete')
      .send({ ticket: 'registration_1.abc', pin: '482913', firstName: 'X', [field]: 'super_admin' });
    expect(res.status).toBe(400);
  });
  test('the old set-pin endpoint is gone', async () => {
    const res = await request(app).post('/api/auth/register/set-pin').send({ pin: '482913', userType: 'admin' });
    expect(res.status).toBe(404);
  });
});

describe('B-02 x-admin-session backdoor removed', () => {
  test('forged header alone on an admin route → 401', async () => {
    const res = await request(app).get('/api/admin/profile').set('x-admin-session', forgedAdminSession);
    expect(res.status).toBe(401);
  });
  test('forged header on /admin/stats (was unauthenticated) → 401', async () => {
    const res = await request(app).get('/api/admin/stats').set('x-admin-session', forgedAdminSession);
    expect(res.status).toBe(401);
  });
  test('forged header with a non-admin session → 403', async () => {
    const res = await request(app)
      .get('/api/admin/profile')
      .set(as('p1', 'patient'))
      .set('x-admin-session', forgedAdminSession);
    expect(res.status).toBe(403);
  });
  test('announcement POST requires a real admin', async () => {
    const res = await request(app).post('/api/admin/announcements').set('x-admin-session', forgedAdminSession).send({ title: 't', message: 'm' });
    expect(res.status).toBe(401);
  });
});

describe('B-03 stop-gap authentication + tenant binding', () => {
  test.each([
    ['get', '/api/beds/H1/wards'],
    ['put', '/api/beds/H1/beds/B1/discharge'],
    ['get', '/api/hospital/staff/H1'],
    ['put', '/api/hospital/H1/doctors/D1/verify'],
    ['get', '/api/hospital/H1/appointments'],
    ['get', '/api/hospital/H1/compliance'],
    ['post', '/api/config/specializations'],
    ['put', '/api/config/system'],
    ['get', '/api/invoices/admin/revenue'],
  ])('anonymous %s %s → 401', async (method, url) => {
    const res = await request(app)[method](url).send({});
    expect(res.status).toBe(401);
  });

  test('patient session on a hospital route → 403', async () => {
    const res = await request(app).get('/api/beds/H1/wards').set(as('p1', 'patient'));
    expect(res.status).toBe(403);
  });

  test('admin of hospital A asking for hospital B → 404 (existence not leaked)', async () => {
    mockPrisma.hospitalMembership.findMany.mockResolvedValue([{ hospitalId: 'HA' }]);
    const res = await request(app).get('/api/beds/HB/wards').set(as('ha', 'hospital_admin'));
    expect(res.status).toBe(404);
    expect(mockPrisma.ward.findMany).not.toHaveBeenCalled();
  });

  test('admin of hospital A reaches hospital A once approved', async () => {
    mockPrisma.hospitalMembership.findMany.mockResolvedValue([{ hospitalId: 'HA' }]);
    mockPrisma.hospital.findUnique.mockResolvedValue({ status: 'approved' });
    mockPrisma.ward.findMany.mockResolvedValue([]);
    const res = await request(app).get('/api/beds/HA/wards').set(as('ha', 'hospital_admin'));
    expect(res.status).toBe(200);
  });

  test('pending hospital admin cannot manage beds', async () => {
    mockPrisma.hospitalMembership.findMany.mockResolvedValue([{ hospitalId: 'HA' }]);
    mockPrisma.hospital.findUnique.mockResolvedValue({ status: 'pending' });
    const res = await request(app).get('/api/beds/HA/wards').set(as('ha', 'hospital_admin'));
    expect(res.status).toBe(403);
  });

  test('reference-data reads stay public', async () => {
    const res = await request(app).get('/api/config/specializations');
    expect(res.status).toBe(200);
  });
});

describe('N-01 profile registration binds to the authenticated user', () => {
  test('anonymous patient profile creation → 401', async () => {
    const res = await request(app).post('/api/patient/register').send({ userId: 'victim', fullName: 'X', phone: '+919876543210' });
    expect(res.status).toBe(401);
  });
  test('body userId is ignored; the session user is used', async () => {
    mockPrisma.patient.findFirst.mockResolvedValue(null);
    mockPrisma.patient.create.mockResolvedValue({ id: 'pt1', uniquePatientId: 'MV1' });
    const res = await request(app)
      .post('/api/patient/register')
      .set(as('me', 'patient'))
      .send({ userId: 'victim', fullName: 'X', phone: '+919876543210' });
    expect(res.status).toBe(201);
    expect(mockPrisma.patient.create.mock.calls[0][0].data.userId).toBe('me');
  });
  test('a patient account cannot create a doctor profile', async () => {
    const res = await request(app).post('/api/doctor/register').set(as('me', 'patient')).send({});
    expect(res.status).toBe(403);
  });
});

describe('B-11 / D-10 OTPs never reach logs', () => {
  test('registration OTP issuance writes nothing containing the OTP to stdout or the logger', async () => {
    const logger = load('src/utils/logger.util');
    const logged = [];
    const spies = [
      vi.spyOn(console, 'log').mockImplementation((...a) => logged.push(a.join(' '))),
      ...['info', 'warn', 'error', 'debug'].map((lvl) => vi.spyOn(logger, lvl).mockImplementation((...a) => { logged.push(a.join(' ')); return logger; })),
    ];
    const res = await request(app).post('/api/v1/auth/register/initiate').send({ contactMethod: 'email', contactValue: 'new@example.org' });
    spies.forEach((s) => s.mockRestore());
    expect(res.status).toBe(200);
    const body = mockNotifications.sendEmail.mock.calls[0][2];
    const otp = body.match(/>(\d{6})</)[1];
    expect(logged.join('\n')).not.toContain(otp);
    // stored hashed, never in clear
    expect(JSON.stringify(mockPrisma.otpLog.create.mock.calls[0][0])).not.toContain(otp);
  });
});

describe('B-09 / B-10 secrets', () => {
  const strongDb = 'postgresql://u:Zx9-long-random-value@localhost:5432/db';
  const valkey = 'redis://:Zx9-long-random-value@localhost:6379';
  const kek = Buffer.alloc(32, 5).toString('base64');
  test('missing MV_KEK is reported', () => {
    expect(findSecretProblems({ DATABASE_URL: strongDb, REDIS_URL: valkey })).toEqual(['MV_KEK: missing']);
  });
  test('a KEK that is not 32 bytes is rejected', () => {
    expect(findSecretProblems({ MV_KEK: 'change_this_secret_in_production', DATABASE_URL: strongDb, REDIS_URL: valkey })[0]).toMatch(/^MV_KEK: /);
  });
  test('the old compose DB password is rejected', () => {
    expect(findSecretProblems({ MV_KEK: kek, DATABASE_URL: 'postgresql://medivault:medivault123@h/db', REDIS_URL: valkey })[0]).toMatch(/database password/);
  });
  test('server.js refuses to boot with MV_KEK unset', () => {
    // cwd = OS temp dir so dotenv cannot pick up a developer's backend/.env
    const out = spawnSync(process.execPath, [path.join(__dirname, '..', 'server.js')], {
      cwd: os.tmpdir(),
      env: { PATH: process.env.PATH, DATABASE_URL: strongDb },
      encoding: 'utf8',
      timeout: 20000,
    });
    expect(out.status).toBe(1);
    expect(out.stderr).toMatch(/MV_KEK: missing/);
  });
});
