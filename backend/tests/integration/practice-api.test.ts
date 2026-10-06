// Phase 10 (task 10.P): independent (solo) practice registration, through the API on mv_app
// (decision 2026-10-06). A doctor applies publicly with their practice; the practice is a
// pending tenant they own and their doctor profile waits for verification; they set up their
// account from the invitation; a platform administrator decides the practice and its doctor
// together. The owner then administers the practice only — profile and non-clinician staff,
// with a fresh step-up — never other doctors or their own profession type.
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createRequire } from 'node:module';
import { randomBytes, randomUUID } from 'node:crypto';
import request from 'supertest';
import { startTestDb, type TestDb } from './helpers/db.ts';
import { buildTenant, sessionFor, type Session, type Tenant } from './helpers/world.ts';
import { createInvite } from '../../src/platform/auth/invites.ts';

process.env.MV_KEK = randomBytes(32).toString('base64');
process.env.REDIS_URL = ''; // empty = unset; Prisma's .env loading only fills missing variables
const require = createRequire(import.meta.url);

let db: TestDb;
let A: Tenant;
let app: unknown;

const as = (who: Session, method: 'get' | 'post' | 'put', path: string) => {
  const agent = request(app as never);
  return agent[method](path)
    .set('Cookie', who.cookie)
    .set('X-CSRF-Token', who.csrf)
    .set('Idempotency-Key', randomUUID());
};

let phoneSeq = 0;
const application = (tag: string, over: Record<string, unknown> = {}) => ({
  practiceName: `Synthetic Clinic ${tag}`,
  addressLine1: '12 Test Lane',
  city: 'Indore',
  state: 'Madhya Pradesh',
  pincode: '452001',
  practicePhone: '+919812345678',
  fullName: `Synthetic Solo ${tag}`,
  email: `solo.${tag}@test.invalid`,
  phone: `+9197${String(Date.now() + phoneSeq++).slice(-8)}`,
  medicalCouncil: 'Synthetic Medical Council',
  medicalCouncilRegNo: `SMC-${tag}`,
  degree: 'MBBS',
  specialization: 'General Medicine',
  consultationFeePaise: 50_000,
  declaration: true,
  ...over,
});

/** Applies, accepts the invitation (a fresh token: the e-mailed one is sealed in the outbox) and signs in. */
async function applyAndJoin(tag: string) {
  const res = await request(app as never)
    .post('/api/v1/hospitals/practice-applications')
    .send(application(tag));
  expect(res.status).toBe(201);
  const practiceId = res.body.data.id as string;
  const invite = await createInvite(db.su, {
    email: `solo.${tag}@test.invalid`,
    role: 'doctor',
    hospitalId: practiceId,
    invitedBy: null,
    source: 'practice_application',
  });
  const accepted = await request(app as never)
    .post('/api/v1/invites/accept')
    .send({ token: invite.token, password: `Synthetic-Pass-${randomUUID()}` });
  expect(accepted.status).toBe(201);
  const userId = accepted.body.data.userId as string;
  const doctor = await db.su.doctor.findFirstOrThrow({ where: { hospitalId: practiceId } });
  return { practiceId, userId, doctor, session: await sessionFor(db.su, userId, 'doctor', practiceId) };
}

/** Notifications are outbox events delivered by the worker. */
const notified = (userId: string, title: string) =>
  db.su.outboxEvent.count({
    where: {
      topic: 'notification',
      AND: [{ payload: { path: ['userId'], equals: userId } }, { payload: { path: ['title'], equals: title } }],
    },
  });

const decide = (practiceId: string, body: object) =>
  as(A.users.platform_admin, 'post', `/api/v1/platform/hospitals/${practiceId}/decision`).send(body);

beforeAll(async () => {
  db = await startTestDb();
  process.env.DATABASE_URL = db.urlFor('mv_app');
  A = await buildTenant(db.su, 'A');
  app = require('../../src/app.js');
}, 300_000);

afterAll(async () => {
  await db?.stop();
});

describe('independent practice registration', () => {
  test('a public application creates a pending practice owned by a pending doctor, invites the doctor and tells the platform', async () => {
    const tag = randomUUID().slice(0, 6);
    const before = await db.su.outboxEvent.count();
    const res = await request(app as never)
      .post('/api/v1/hospitals/practice-applications')
      .send(application(tag));
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ name: `Synthetic Clinic ${tag}`, status: 'pending' });
    const practice = await db.su.hospital.findUniqueOrThrow({ where: { id: res.body.data.id } });
    expect(practice).toMatchObject({ kind: 'INDEPENDENT_PRACTICE', status: 'pending', registrationNumber: null });
    const doctor = await db.su.doctor.findUniqueOrThrow({ where: { id: practice.ownerDoctorId as string } });
    expect(doctor).toMatchObject({
      hospitalId: practice.id,
      status: 'pending_admin',
      doctorType: 'individual',
      professionType: 'MEDICAL_PRACTITIONER',
      isActive: false,
      userId: null,
    });
    const invite = await db.su.userInvite.findFirstOrThrow({ where: { hospitalId: practice.id } });
    expect(invite).toMatchObject({ role: 'doctor', source: 'practice_application', acceptedAt: null });
    expect(await db.su.outboxEvent.count()).toBeGreaterThan(before);
    expect(await notified(A.users.platform_admin.userId, 'New independent practice application')).toBeGreaterThan(0);
    expect(
      await db.su.outboxEvent.count({
        where: { topic: 'invite.email', payload: { path: ['role'], equals: 'doctor' } },
      }),
    ).toBeGreaterThan(0);
    // The public status lookup shows name and status only.
    const st = await request(app as never).get(`/api/v1/hospitals/applications/${practice.id}`);
    expect(st.body.data).toMatchObject({ status: 'pending' });
    expect(JSON.stringify(st.body)).not.toContain('solo.');
  });

  test('duplicates and a missing declaration are refused', async () => {
    const tag = randomUUID().slice(0, 6);
    const first = await request(app as never)
      .post('/api/v1/hospitals/practice-applications')
      .send(application(tag));
    expect(first.status).toBe(201);
    const again = await request(app as never)
      .post('/api/v1/hospitals/practice-applications')
      .send(application(tag, { medicalCouncilRegNo: `OTHER-${tag}` }));
    expect(again.body.error.code).toBe('ACCOUNT_EXISTS');
    const sameCouncil = await request(app as never)
      .post('/api/v1/hospitals/practice-applications')
      .send(application(`${tag}b`, { medicalCouncilRegNo: `smc-${tag}` }));
    expect(sameCouncil.body.error.code).toBe('ALREADY_REGISTERED');
    const undeclared = await request(app as never)
      .post('/api/v1/hospitals/practice-applications')
      .send(application(`${tag}c`, { declaration: false }));
    expect(undeclared.status).toBe(400);
  });

  test('before approval the owner sees the application but cannot work at or administer the practice', async () => {
    const { practiceId, doctor, session } = await applyAndJoin(randomUUID().slice(0, 6));
    expect(doctor.userId).toBe(session.userId);
    const me = await as(session, 'get', '/api/v1/hospitals/me');
    expect(me.body.data).toMatchObject({ id: practiceId, kind: 'INDEPENDENT_PRACTICE', status: 'pending' });
    expect((await as(session, 'get', '/api/v1/staff')).body.error.code).toBe('HOSPITAL_NOT_APPROVED');
    expect((await as(session, 'put', '/api/v1/hospitals/me').send({ version: 1, landmark: 'x' })).body.error.code).toBe(
      'HOSPITAL_NOT_APPROVED',
    );
    // The doctor's own registration is decided with the practice, not on its own.
    const direct = await as(A.users.platform_admin, 'post', `/api/v1/platform/doctors/${doctor.id}/decision`).send({
      decision: 'approve',
    });
    expect(direct.body.error.code).toBe('DECIDE_PRACTICE');
  });

  test('approving the practice verifies and activates its doctor, notifies them and is audited', async () => {
    const { practiceId, doctor, session } = await applyAndJoin(randomUUID().slice(0, 6));
    const ok = await decide(practiceId, { decision: 'approve' });
    expect(ok.status).toBe(200);
    expect(ok.body.data).toMatchObject({ status: 'approved', kind: 'INDEPENDENT_PRACTICE' });
    expect(ok.body.data).not.toHaveProperty('ownerDoctorId');
    expect(await db.su.doctor.findUniqueOrThrow({ where: { id: doctor.id } })).toMatchObject({
      status: 'approved',
      isActive: true,
      verifiedBy: 'admin',
      verifiedById: A.users.platform_admin.userId,
    });
    expect(await notified(session.userId, 'Practice approved')).toBe(1);
    expect(await db.su.adminAudit.count({ where: { targetId: practiceId, action: 'hospital.approve' } })).toBe(1);
    expect((await as(session, 'get', '/api/v1/staff')).status).toBe(200);
  });

  test("the owner administers their practice's profile and staff with a fresh step-up, but never doctors", async () => {
    const { practiceId, doctor, session } = await applyAndJoin(randomUUID().slice(0, 6));
    await decide(practiceId, { decision: 'approve' });
    const tag = randomUUID().slice(0, 6);
    const staff = {
      fullName: 'Synthetic Receptionist',
      role: 'receptionist',
      phone: `+9196${String(Date.now()).slice(-8)}`,
      email: `rec.${tag}@test.invalid`,
    };
    // Changes need a recent step-up.
    const stale = await sessionFor(db.su, session.userId, 'doctor', practiceId, false);
    expect((await as(stale, 'post', '/api/v1/staff').send(staff)).body.error.code).toBe('STEP_UP_REQUIRED');
    const me = (await as(session, 'get', '/api/v1/hospitals/me')).body.data;
    const edited = await as(session, 'put', '/api/v1/hospitals/me').send({
      version: me.version,
      landmark: 'Near park',
    });
    expect(edited.body.data.landmark).toBe('Near park');
    expect(await db.su.adminAudit.count({ where: { action: 'hospital.update', targetId: practiceId } })).toBe(1);
    const added = await as(session, 'post', '/api/v1/staff').send(staff);
    expect(added.status).toBe(201);
    expect(
      await db.su.userInvite.count({ where: { email: staff.email, hospitalId: practiceId, role: 'receptionist' } }),
    ).toBe(1);
    // Generic invitations: nursing/non-clinician staff only.
    const nurse = await as(session, 'post', '/api/v1/invites').send({ email: `n.${tag}@test.invalid`, role: 'nurse' });
    expect(nurse.status).toBe(201);
    for (const role of ['doctor', 'hospital_admin'])
      expect(
        (await as(session, 'post', '/api/v1/invites').send({ email: `${role}.${tag}@test.invalid`, role })).status,
      ).toBe(403);
    expect((await as(session, 'get', '/api/v1/invites')).body.data.length).toBeGreaterThanOrEqual(2);
    // Clinician management stays with hospital administrators: no doctors added, and no change
    // to the owner's own profession type (which would change prescribing rights).
    const addDoctor = await as(session, 'post', '/api/v1/hospitals/me/doctors').send({
      fullName: 'Another Doctor',
      email: `d.${tag}@test.invalid`,
      phone: '+919800011122',
      degree: 'MBBS',
    });
    expect(addDoctor.status).toBe(403);
    const selfElevate = await as(session, 'put', `/api/v1/hospitals/me/doctors/${doctor.id}/settings`).send({
      version: doctor.version,
      professionType: 'DENTAL_SURGEON',
    });
    expect(selfElevate.status).toBe(403);
    expect((await db.su.doctor.findUniqueOrThrow({ where: { id: doctor.id } })).professionType).toBe(
      'MEDICAL_PRACTITIONER',
    );
    expect(
      (await as(session, 'post', '/api/v1/hospitals/me/doctor-invites').send({ email: `x.${tag}@test.invalid` }))
        .status,
    ).toBe(403);
  });

  test('ownership is per practice: a hospital doctor gains nothing, and an owner has no rights elsewhere', async () => {
    const hospitalDoctor = A.users.doctor;
    expect((await as(hospitalDoctor, 'get', '/api/v1/staff')).status).toBe(403);
    expect(
      (await as(hospitalDoctor, 'post', '/api/v1/invites').send({ email: 'z@test.invalid', role: 'nurse' })).status,
    ).toBe(403);
    const { userId, practiceId } = await applyAndJoin(randomUUID().slice(0, 6));
    await decide(practiceId, { decision: 'approve' });
    // The same owner, now also a member of hospital A, is an ordinary doctor there.
    await db.su.hospitalMembership.create({ data: { userId, hospitalId: A.hospitalId, role: 'doctor' } });
    const atA = await sessionFor(db.su, userId, 'doctor', A.hospitalId);
    expect((await as(atA, 'get', '/api/v1/staff')).status).toBe(403);
    expect(
      (
        await as(atA, 'post', '/api/v1/invites').send({
          email: 'y@test.invalid',
          role: 'nurse',
          hospitalId: A.hospitalId,
        })
      ).status,
    ).toBe(403);
    const tag = randomUUID().slice(0, 6);
    // Hospital administrators keep clinician management: authorised, so the (incomplete) body is
    // what is refused.
    const reg = await as(A.users.hospital_admin, 'post', '/api/v1/hospitals/me/doctors').send({
      fullName: 'Synthetic Physician',
      email: `phys.${tag}@test.invalid`,
    });
    expect(reg.status).toBe(400);
  });

  test('a rejected practice rejects its doctor; resubmission returns both to review', async () => {
    const { practiceId, doctor, session } = await applyAndJoin(randomUUID().slice(0, 6));
    expect((await decide(practiceId, { decision: 'reject' })).status).toBe(400);
    const rej = await decide(practiceId, { decision: 'reject', reason: 'Registration certificate unreadable' });
    expect(rej.body.data.status).toBe('rejected');
    expect(await db.su.doctor.findUniqueOrThrow({ where: { id: doctor.id } })).toMatchObject({
      status: 'rejected',
      rejectionReason: 'Registration certificate unreadable',
    });
    const re = await as(session, 'post', '/api/v1/hospitals/me/resubmit').send({ addressLine1: '14 Test Lane' });
    expect(re.body.data.status).toBe('pending');
    expect((await db.su.doctor.findUniqueOrThrow({ where: { id: doctor.id } })).status).toBe('pending_admin');
    expect((await decide(practiceId, { decision: 'approve' })).body.data.status).toBe('approved');
    expect((await db.su.doctor.findUniqueOrThrow({ where: { id: doctor.id } })).status).toBe('approved');
  });
});
