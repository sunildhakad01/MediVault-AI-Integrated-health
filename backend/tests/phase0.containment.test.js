/**
 * Phase 0 containment — gate tests (brief §6 Phase 0, Gate 0).
 * External services are mocked; these drive the real Express app over HTTP.
 */
process.env.JWT_SECRET = 'unit-test-secret-0123456789abcdef0123456789';
process.env.JWT_EXPIRES_IN = '15m';

const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

jest.mock('../src/config/redis', () => ({
  getRedisClient: () => ({ get: jest.fn(async () => null), set: jest.fn(), incr: jest.fn(async () => 1), expire: jest.fn() }),
}));

const mockPrisma = {
  hospital: { findMany: jest.fn(), findUnique: jest.fn() },
  doctor: { findMany: jest.fn(), findFirst: jest.fn(), create: jest.fn() },
  hospitalStaff: { findMany: jest.fn() },
  patient: { findFirst: jest.fn(), create: jest.fn() },
  ward: { findMany: jest.fn() },
  user: { findFirst: jest.fn(), findMany: jest.fn(async () => []) },
  otpLog: { count: jest.fn(async () => 0), create: jest.fn() },
  specialization: { count: jest.fn(async () => 1), findMany: jest.fn(async () => []) },
  systemConfig: { findUnique: jest.fn(async () => ({})) },
};
jest.mock('../src/config/prisma', () => mockPrisma);
jest.mock('../src/config/fabric', () => ({
  submitTransaction: jest.fn(), submitTransactionTo: jest.fn(), registerUser: jest.fn(), enrollUser: jest.fn(),
}));
jest.mock('../src/services/email.service', () => ({ sendOTPEmail: jest.fn(async () => {}) }));

const request = require('supertest');
const app = require('../src/app');
const { generateToken } = require('../src/utils/jwt.util');
const { findSecretProblems } = require('../src/config/secrets');

const bearer = (claims) => `Bearer ${generateToken(claims)}`;
const forgedAdminSession = Buffer.from(JSON.stringify({ role: 'admin', email: 'x@y.z' })).toString('base64');

beforeEach(() => jest.clearAllMocks());

describe('B-01 public registration creates patients only', () => {
  test.each(['admin', 'hospital_admin', 'hospital', 'pharmacy', 'doctor'])('set-pin with userType=%s → 400', async (userType) => {
    const res = await request(app)
      .post('/api/auth/register/set-pin')
      .set('Authorization', 'Bearer temp')
      .send({ pin: '482913', pinLength: 6, userType });
    expect(res.status).toBe(400);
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
  test('forged header with a non-admin token → 403', async () => {
    const res = await request(app)
      .get('/api/admin/profile')
      .set('Authorization', bearer({ userId: 'p1', userType: 'patient' }))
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

  test('patient token on a hospital route → 403', async () => {
    const res = await request(app).get('/api/beds/H1/wards').set('Authorization', bearer({ userId: 'p1', userType: 'patient' }));
    expect(res.status).toBe(403);
  });

  test('admin of hospital A asking for hospital B → 404 (existence not leaked)', async () => {
    mockPrisma.hospital.findMany.mockResolvedValue([{ id: 'HA' }]);
    const res = await request(app).get('/api/beds/HB/wards').set('Authorization', bearer({ userId: 'ha', userType: 'hospital_admin' }));
    expect(res.status).toBe(404);
    expect(mockPrisma.ward.findMany).not.toHaveBeenCalled();
  });

  test('admin of hospital A reaches hospital A once approved', async () => {
    mockPrisma.hospital.findMany.mockResolvedValue([{ id: 'HA' }]);
    mockPrisma.hospital.findUnique.mockResolvedValue({ status: 'approved' });
    mockPrisma.ward.findMany.mockResolvedValue([]);
    const res = await request(app).get('/api/beds/HA/wards').set('Authorization', bearer({ userId: 'ha', userType: 'hospital_admin' }));
    expect(res.status).toBe(200);
  });

  test('pending hospital admin cannot manage beds', async () => {
    mockPrisma.hospital.findMany.mockResolvedValue([{ id: 'HA' }]);
    mockPrisma.hospital.findUnique.mockResolvedValue({ status: 'pending' });
    const res = await request(app).get('/api/beds/HA/wards').set('Authorization', bearer({ userId: 'ha', userType: 'hospital_admin' }));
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
  test('body userId is ignored; the token user is used', async () => {
    mockPrisma.patient.findFirst.mockResolvedValue(null);
    mockPrisma.patient.create.mockResolvedValue({ id: 'pt1', uniquePatientId: 'MV1' });
    const res = await request(app)
      .post('/api/patient/register')
      .set('Authorization', bearer({ userId: 'me', userType: 'patient' }))
      .send({ userId: 'victim', fullName: 'X', phone: '+919876543210' });
    expect(res.status).toBe(201);
    expect(mockPrisma.patient.create.mock.calls[0][0].data.userId).toBe('me');
  });
  test('a patient account cannot create a doctor profile', async () => {
    const res = await request(app).post('/api/doctor/register').set('Authorization', bearer({ userId: 'me', userType: 'patient' })).send({});
    expect(res.status).toBe(403);
  });
});

describe('B-11 / D-10 OTPs never reach logs', () => {
  test('registration OTP issuance writes nothing containing the OTP to stdout or the logger', async () => {
    const logger = require('../src/utils/logger.util');
    const logged = [];
    const spies = [
      jest.spyOn(console, 'log').mockImplementation((...a) => logged.push(a.join(' '))),
      ...['info', 'warn', 'error', 'debug'].map((lvl) => jest.spyOn(logger, lvl).mockImplementation((...a) => { logged.push(a.join(' ')); return logger; })),
    ];
    const { sendOTPEmail } = require('../src/services/email.service');
    const res = await request(app).post('/api/auth/register/initiate').send({ contactMethod: 'email', contactValue: 'new@example.org' });
    spies.forEach((s) => s.mockRestore());
    expect(res.status).toBeLessThan(300);
    const otp = sendOTPEmail.mock.calls[0][1];
    expect(otp).toMatch(/^\d{6}$/);
    expect(logged.join('\n')).not.toContain(otp);
  });
});

describe('B-09 / B-10 secrets', () => {
  const strongDb = 'postgresql://u:Zx9-long-random-value@localhost:5432/db';
  test('missing JWT_SECRET is reported', () => {
    expect(findSecretProblems({ DATABASE_URL: strongDb })).toEqual(['JWT_SECRET: missing']);
  });
  test('the old hardcoded fallback is rejected', () => {
    expect(findSecretProblems({ JWT_SECRET: 'change_this_secret_in_production', DATABASE_URL: strongDb })[0]).toMatch(/known-weak/);
  });
  test('the old compose DB password is rejected', () => {
    expect(findSecretProblems({ JWT_SECRET: 'x'.repeat(40), DATABASE_URL: 'postgresql://medivault:medivault123@h/db' })[0]).toMatch(/database password/);
  });
  test('server.js refuses to boot with JWT_SECRET unset', () => {
    // cwd = OS temp dir so dotenv cannot pick up a developer's backend/.env
    const out = spawnSync(process.execPath, [path.join(__dirname, '..', 'server.js')], {
      cwd: os.tmpdir(),
      env: { PATH: process.env.PATH, DATABASE_URL: strongDb },
      encoding: 'utf8',
      timeout: 20000,
    });
    expect(out.status).toBe(1);
    expect(out.stderr).toMatch(/JWT_SECRET: missing/);
  });
});
