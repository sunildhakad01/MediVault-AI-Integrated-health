// Phase 5 (brief §6 Phase 5.2–5.9, 5.14) against a real PostgreSQL 17 with the
// API on mv_app: error envelope + request ids, strict input validation, the rate
// limiter, idempotency keys, optimistic concurrency, tenant isolation of the
// lab-test catalogue, announcement targeting and the OpenAPI document.
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createRequire } from 'node:module';
import { randomBytes, randomUUID } from 'node:crypto';
import request from 'supertest';
import { startTestDb, type TestDb } from './helpers/db.ts';
import { buildTenant, type Session, type Tenant } from './helpers/world.ts';
import { grantConsent } from '../../src/platform/consent/grants.ts';

process.env.MV_KEK = randomBytes(32).toString('base64');
// This file tests the limiter itself (the other suites run with it off).
process.env.MV_RATE_LIMITS = 'on';
process.env.REDIS_URL = ''; // empty = unset; Prisma's .env loading only fills missing variables
const require = createRequire(import.meta.url);

let db: TestDb;
let A: Tenant;
let B: Tenant;
let app: unknown;

const as = (who: Session, method: 'get' | 'post' | 'put' | 'delete', path: string) => {
  const agent = request(app as never);
  return agent[method](path).set('Cookie', who.cookie).set('X-CSRF-Token', who.csrf);
};

beforeAll(async () => {
  db = await startTestDb();
  process.env.DATABASE_URL = db.urlFor('mv_app');
  A = await buildTenant(db.su, 'A');
  B = await buildTenant(db.su, 'B');
  app = require('../../src/app.js');
}, 300_000);

afterAll(async () => {
  await db?.stop();
});

describe('error envelope and request ids (5.4)', () => {
  test('every response carries a UUIDv7 X-Request-Id; errors use the envelope', async () => {
    const res = await request(app as never).get('/api/v1/nope');
    expect(res.status).toBe(404);
    expect(res.headers['x-request-id']).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(res.body).toMatchObject({
      success: false,
      error: { code: 'ROUTE_NOT_FOUND', requestId: res.headers['x-request-id'] },
    });
  });

  test('a well-formed incoming X-Request-Id is propagated, a malformed one replaced', async () => {
    const id = randomUUID();
    const ok = await request(app as never)
      .get('/health/live')
      .set('X-Request-Id', id);
    expect(ok.headers['x-request-id']).toBe(id);
    const bad = await request(app as never)
      .get('/health/live')
      .set('X-Request-Id', '<script>');
    expect(bad.headers['x-request-id']).not.toBe('<script>');
  });

  test('malformed JSON is a 400 VALIDATION_FAILED, never a stack trace', async () => {
    const res = await as(A.users.hospital_admin, 'post', '/api/v1/config/lab-tests')
      .set('Content-Type', 'application/json')
      .send('{"code": ');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
    expect(JSON.stringify(res.body)).not.toMatch(/at .*\.(js|ts):\d+/);
  });
});

describe('strict validation (5.2)', () => {
  test('unknown query keys, unknown body keys and out-of-range values are rejected', async () => {
    const q = await request(app as never).get('/api/v1/config/departments?hospitalId=x&extra=1');
    expect(q.status).toBe(400);
    expect(q.body.error.details[0].message).toMatch(/Unrecognized key/);

    const extra = await as(A.users.hospital_admin, 'post', '/api/v1/config/lab-tests').send({
      code: 'CBC',
      name: 'Complete blood count',
      pricePaise: 25000,
      turnaroundHours: 24,
      hospitalId: B.hospitalId,
    });
    expect(extra.status).toBe(400);

    const negative = await as(A.users.hospital_admin, 'post', '/api/v1/config/lab-tests').send({
      code: 'CBC',
      name: 'Complete blood count',
      pricePaise: -1,
      turnaroundHours: 24,
    });
    expect(negative.status).toBe(400);
    expect(negative.body.error.details[0].path).toBe('pricePaise');
  });

  test('unknown platform settings are rejected; known ones are typed', async () => {
    const admin = A.users.platform_admin;
    expect((await as(admin, 'put', '/api/v1/config/system/anything').send({ value: 1 })).status).toBe(400);
    expect((await as(admin, 'put', '/api/v1/config/system/default_slot_duration').send({ value: 500 })).status).toBe(
      400,
    );
    const ok = await as(admin, 'put', '/api/v1/config/system/default_slot_duration').send({ value: 20 });
    expect(ok.status).toBe(200);
    const read = await as(admin, 'get', '/api/v1/config/system');
    expect(read.body.data.default_slot_duration).toBe(20);
  });
});

describe('lab-test catalogue: tenancy and optimistic concurrency (5.12)', () => {
  test('hospital A’s tests are invisible to hospital B, even at the database (RLS)', async () => {
    const created = await as(A.users.hospital_admin, 'post', '/api/v1/config/lab-tests').send({
      code: 'lft',
      name: 'Liver function tests',
      pricePaise: 45050,
      turnaroundHours: 12,
    });
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({ code: 'LFT', pricePaise: 45050, version: 1 });
    const id = created.body.data.id as string;

    const mine = await as(A.users.doctor, 'get', '/api/v1/config/lab-tests');
    expect(mine.body.data.map((t: { id: string }) => t.id)).toContain(id);
    const theirs = await as(B.users.hospital_admin, 'get', '/api/v1/config/lab-tests');
    expect(theirs.body.data.map((t: { id: string }) => t.id)).not.toContain(id);

    const steal = await as(B.users.hospital_admin, 'put', `/api/v1/config/lab-tests/${id}`).send({
      name: 'Hijacked',
      version: 1,
    });
    expect(steal.status).toBe(404);
    const hide = await as(B.users.hospital_admin, 'delete', `/api/v1/config/lab-tests/${id}`);
    expect(hide.status).toBe(404);

    const dup = await as(A.users.hospital_admin, 'post', '/api/v1/config/lab-tests').send({
      code: 'LFT',
      name: 'Duplicate',
      pricePaise: 1,
      turnaroundHours: 1,
    });
    expect(dup.status).toBe(409);
  });

  test('a stale version is a 409 STALE_VERSION and changes nothing', async () => {
    const created = await as(A.users.hospital_admin, 'post', '/api/v1/config/lab-tests').send({
      code: 'TSH',
      name: 'Thyroid stimulating hormone',
      pricePaise: 30000,
      turnaroundHours: 24,
    });
    const id = created.body.data.id as string;
    const first = await as(A.users.hospital_admin, 'put', `/api/v1/config/lab-tests/${id}`).send({
      pricePaise: 32000,
      version: 1,
    });
    expect(first.status).toBe(200);
    expect(first.body.data.version).toBe(2);
    const stale = await as(A.users.hospital_admin, 'put', `/api/v1/config/lab-tests/${id}`).send({
      pricePaise: 1,
      version: 1,
    });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('STALE_VERSION');
    const row = await db.su.labTest.findUniqueOrThrow({ where: { id } });
    expect(row.pricePaise).toBe(32000);
  });

  test('a failed builder route keeps nothing it wrote (rollback on 4xx)', async () => {
    const before = await db.su.labTest.count();
    const res = await as(A.users.hospital_admin, 'put', `/api/v1/config/lab-tests/${randomUUID()}`).send({
      name: 'x y',
      version: 1,
    });
    expect(res.status).toBe(404);
    expect(await db.su.labTest.count()).toBe(before);
  });
});

describe('idempotency keys (5.6)', () => {
  const body = {
    title: 'Planned maintenance',
    message: 'The platform is read-only on Sunday 02:00–03:00 IST.',
    targets: ['all'],
  };

  test('missing key → 400; same key + same body → the original response, one row', async () => {
    const admin = A.users.platform_admin;
    expect((await as(admin, 'post', '/api/v1/announcements').send(body)).status).toBe(400);

    const key = randomUUID();
    const first = await as(admin, 'post', '/api/v1/announcements').set('Idempotency-Key', key).send(body);
    expect(first.status).toBe(201);
    const again = await as(admin, 'post', '/api/v1/announcements').set('Idempotency-Key', key).send(body);
    expect(again.status).toBe(201);
    expect(again.headers['idempotent-replayed']).toBe('true');
    expect(again.body.data.id).toBe(first.body.data.id);
    expect(await db.su.announcement.count({ where: { title: body.title } })).toBe(1);
    expect(await db.su.adminAudit.count({ where: { targetId: first.body.data.id } })).toBe(1);
  });

  test('same key with a different body → 422 IDEMPOTENCY_KEY_REUSED', async () => {
    const admin = A.users.platform_admin;
    const key = randomUUID();
    await as(admin, 'post', '/api/v1/announcements')
      .set('Idempotency-Key', key)
      .send({ ...body, title: 'First title' });
    const reuse = await as(admin, 'post', '/api/v1/announcements')
      .set('Idempotency-Key', key)
      .send({ ...body, title: 'Other title' });
    expect(reuse.status).toBe(422);
    expect(reuse.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  test('concurrent duplicates create one row', async () => {
    const admin = A.users.platform_admin;
    const key = randomUUID();
    const b = { ...body, title: 'Concurrent announcement' };
    const results = await Promise.all(
      Array.from({ length: 5 }, () => as(admin, 'post', '/api/v1/announcements').set('Idempotency-Key', key).send(b)),
    );
    for (const r of results) expect([201, 409]).toContain(r.status);
    expect(await db.su.announcement.count({ where: { title: b.title } })).toBe(1);
  });
});

describe('announcements are delivered by audience', () => {
  test('patients see "patients" and "all", not "hospitals"; scheduled ones stay hidden', async () => {
    const admin = A.users.platform_admin;
    const post = (title: string, targets: string[], scheduledAt?: string) =>
      as(admin, 'post', '/api/v1/announcements')
        .set('Idempotency-Key', randomUUID())
        .send({ title, message: 'Synthetic message', targets, scheduledAt });
    await post('For patients', ['patients']);
    await post('For hospitals', ['hospitals']);
    await post('Later for all', ['all'], new Date(Date.now() + 86_400_000).toISOString());
    const seen = await as(A.users.patient, 'get', '/api/v1/announcements?limit=100');
    const titles = seen.body.data.map((a: { title: string }) => a.title);
    expect(titles).toContain('For patients');
    expect(titles).not.toContain('For hospitals');
    expect(titles).not.toContain('Later for all');
    const all = await as(admin, 'get', '/api/v1/announcements?limit=100');
    expect(all.body.data.map((a: { title: string }) => a.title)).toContain('Later for all');
  });

  test('cursor pagination: limit ≤ 100, nextCursor walks the list without repeats', async () => {
    const admin = A.users.platform_admin;
    expect((await as(admin, 'get', '/api/v1/announcements?limit=101')).status).toBe(400);
    const seen = new Set<string>();
    let cursor: string | null = null;
    do {
      const res = await as(admin, 'get', `/api/v1/announcements?limit=2${cursor ? `&cursor=${cursor}` : ''}`);
      expect(res.status).toBe(200);
      for (const a of res.body.data as Array<{ id: string }>) {
        expect(seen.has(a.id)).toBe(false);
        seen.add(a.id);
      }
      cursor = res.body.meta.nextCursor;
    } while (cursor);
    expect(seen.size).toBe(await db.su.announcement.count());
  });
});

/** A date ≥ 3 days ahead falling on `dow` (0 = Sunday), as YYYY-MM-DD. */
function nextWeekday(dow: number): string {
  const d = new Date(Date.now() + 3 * 86_400_000);
  while (d.getUTCDay() !== dow) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

describe('weekly schedule and slots (5.7)', () => {
  const week = [
    { dayOfWeek: 1, startTime: '09:00', endTime: '12:00', slotDurationMinutes: 30 },
    { dayOfWeek: 2, startTime: '09:00', endTime: '12:00', slotDurationMinutes: 30 },
  ];

  test('only the doctor themself changes it; an invalid schedule changes nothing', async () => {
    const path = `/api/v1/availability/${A.ids.doctor}`;
    expect((await as(A.users.doctor, 'put', path).send({ schedule: week })).status).toBe(200);
    // Another doctor at the same hospital: not theirs.
    const other = await db.su.doctor.findUniqueOrThrow({ where: { id: A.ids.otherDoctor } });
    const otherSession = await (
      await import('./helpers/world.ts')
    ).sessionFor(db.su, other.userId as string, 'doctor', A.hospitalId);
    expect((await as(otherSession, 'put', path).send({ schedule: [] })).status).toBe(404);
    // Duplicate weekday → 400, and the stored schedule is untouched.
    const bad = await as(A.users.doctor, 'put', path).send({ schedule: [week[0], week[0]] });
    expect(bad.status).toBe(400);
    const read = await request(app as never).get(path);
    expect(read.body.data.schedule.map((d: { dayOfWeek: number }) => d.dayOfWeek)).toEqual([1, 2]);
    expect(read.body.data.schedule[0]).toMatchObject({ startTime: '09:00', endTime: '12:00' });
  });

  test('free slots subtract booked appointments and leave days', async () => {
    const monday = nextWeekday(1);
    const before = await request(app as never).get(`/api/v1/availability/${A.ids.doctor}/slots?date=${monday}`);
    expect(before.status).toBe(200);
    expect(before.body.data.slots.map((x: { slotStart: string }) => x.slotStart)).toContain('10:00');
    // Book 10:00 IST (04:30 UTC).
    await db.su.appointment.create({
      data: {
        patientId: A.ids.patient as string,
        doctorId: A.ids.doctor as string,
        hospitalId: A.hospitalId,
        startsAt: new Date(`${monday}T04:30:00Z`),
        endsAt: new Date(`${monday}T05:00:00Z`),
        status: 'scheduled',
      },
    });
    const after = await request(app as never).get(`/api/v1/availability/${A.ids.doctor}/slots?date=${monday}`);
    const starts = after.body.data.slots.map((x: { slotStart: string }) => x.slotStart);
    expect(starts).not.toContain('10:00');
    expect(starts).toContain('10:30');

    const tuesday = nextWeekday(2);
    const leave = await as(A.users.doctor, 'post', `/api/v1/availability/${A.ids.doctor}/leave`).send({
      leaveDate: tuesday,
    });
    expect(leave.status).toBe(201);
    const off = await request(app as never).get(`/api/v1/availability/${A.ids.doctor}/slots?date=${tuesday}`);
    expect(off.body.data).toMatchObject({ available: false, reason: 'ON_LEAVE', slots: [] });
    const twice = await as(A.users.doctor, 'post', `/api/v1/availability/${A.ids.doctor}/leave`).send({
      leaveDate: tuesday,
    });
    expect(twice.status).toBe(409);
  });
});

describe('ratings', () => {
  test('a patient rates their completed appointment once; the average updates atomically', async () => {
    const appt = await db.su.appointment.create({
      data: {
        patientId: A.ids.patient as string,
        doctorId: A.ids.doctor as string,
        hospitalId: A.hospitalId,
        startsAt: new Date('2026-09-01T04:00:00Z'),
        endsAt: new Date('2026-09-01T04:30:00Z'),
        status: 'completed',
      },
    });
    const before = await db.su.doctor.findUniqueOrThrow({ where: { id: A.ids.doctor } });
    const res = await as(A.users.patient, 'post', '/api/v1/ratings').send({
      appointmentId: appt.id,
      stars: 4,
      review: 'Clear explanation',
    });
    expect(res.status).toBe(201);
    const again = await as(A.users.patient, 'post', '/api/v1/ratings').send({ appointmentId: appt.id, stars: 1 });
    expect(again.status).toBe(409);
    const after = await db.su.doctor.findUniqueOrThrow({ where: { id: A.ids.doctor } });
    expect(after.ratingCount).toBe(before.ratingCount + 1);
    // Another hospital's patient cannot rate it (not theirs → 404).
    const foreign = await as(B.users.patient, 'post', '/api/v1/ratings').send({ appointmentId: appt.id, stars: 5 });
    expect(foreign.status).toBe(404);
    const pub = await request(app as never).get(`/api/v1/ratings/doctor/${A.ids.doctor}`);
    expect(pub.body.data.reviews).toContainEqual({
      stars: 4,
      review: 'Clear explanation',
      createdAt: expect.any(String),
    });
    expect(JSON.stringify(pub.body)).not.toContain(A.ids.patient as string);
  });
});

describe('beds: contention and admission history (5.7, B-31)', () => {
  const key = () => ({ 'Idempotency-Key': randomUUID() });

  test('10 concurrent admissions to one bed → exactly one succeeds; one patient cannot hold two beds', async () => {
    const nurse = A.users.nurse;
    const ward = await as(A.users.hospital_admin, 'post', '/api/v1/beds/wards')
      .set(key())
      .send({ name: 'Contention Ward', type: 'general', totalBeds: 3 });
    expect(ward.status).toBe(201);
    const beds = await as(nurse, 'get', `/api/v1/beds?wardId=${ward.body.data.id}`);
    const [b1, b2] = beds.body.data as Array<{ id: string }>;

    // Ten different registered patients race for bed 1.
    const patients = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        db.su.patient.create({
          data: { fullName: `Synthetic Contender ${i}`, phone: `+9190000000${String(i).padStart(2, '0')}` },
        }),
      ),
    );
    const results = await Promise.all(
      patients.map((p) =>
        as(nurse, 'post', `/api/v1/beds/${b1?.id}/admit`)
          .set(key())
          .send({ patientId: p.uniquePatientId, reason: 'Observation' }),
      ),
    );
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    for (const r of results.filter((x) => x.status !== 200)) expect(r.body.error.code).toBe('BED_NOT_AVAILABLE');
    expect(await db.su.bedAdmission.count({ where: { bedId: b1?.id, dischargedAt: null } })).toBe(1);

    // The admitted patient cannot be admitted to bed 2 as well.
    const winner = results.find((r) => r.status === 200)?.body.data.admission.patient.uniquePatientId;
    const second = await as(nurse, 'post', `/api/v1/beds/${b2?.id}/admit`)
      .set(key())
      .send({ patientId: winner, reason: 'Observation' });
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('PATIENT_ALREADY_ADMITTED');

    // Occupied beds cannot be flipped by hand; discharge closes the admission.
    expect(
      (await as(nurse, 'put', `/api/v1/beds/${b1?.id}/status`).send({ status: 'available' })).body.error.code,
    ).toBe('BED_OCCUPIED');
    const out = await as(nurse, 'post', `/api/v1/beds/${b1?.id}/discharge`)
      .set(key())
      .send({ summary: 'Recovered', condition: 'improved' });
    expect(out.status).toBe(200);
    expect(out.body.data.status).toBe('available');
    const history = await db.su.bedAdmission.findFirstOrThrow({ where: { id: out.body.data.discharged.admissionId } });
    expect(history.dischargedAt).not.toBeNull();
    expect(history.admissionReason).toBe('Observation');
    // Discharging an empty bed is refused.
    const again = await as(nurse, 'post', `/api/v1/beds/${b1?.id}/discharge`)
      .set(key())
      .send({ summary: 'x y z', condition: 'stable' });
    expect(again.body.error.code).toBe('BED_NOT_OCCUPIED');
  }, 60_000);

  test('totalBeds is bounded and another hospital’s bed is not found', async () => {
    const big = await as(A.users.hospital_admin, 'post', '/api/v1/beds/wards')
      .set(key())
      .send({ name: 'Huge', type: 'general', totalBeds: 501 });
    expect(big.status).toBe(400);
    const ward = await as(A.users.hospital_admin, 'post', '/api/v1/beds/wards')
      .set(key())
      .send({ name: 'Tenant Ward', type: 'icu', totalBeds: 1 });
    const bed = (await as(A.users.nurse, 'get', `/api/v1/beds?wardId=${ward.body.data.id}`)).body.data[0];
    const swap = await as(B.users.nurse, 'put', `/api/v1/beds/${bed.id}/status`).send({ status: 'maintenance' });
    expect(swap.status).toBe(404);
  });
});

describe('consultation note drafts (5.12)', () => {
  test('the appointment’s doctor writes with optimistic concurrency; quick notes append', async () => {
    const appt = await db.su.appointment.create({
      data: {
        patientId: A.ids.patient as string,
        doctorId: A.ids.doctor as string,
        hospitalId: A.hospitalId,
        startsAt: new Date(Date.now() + 3_600_000),
        endsAt: new Date(Date.now() + 5_400_000),
        status: 'confirmed',
        reason: 'Sore throat',
      },
    });
    // Booking grants the treating clinician consent by default (patient.routes booking).
    await grantConsent(db.su, {
      patientId: A.ids.patient as string,
      granteeUserId: A.users.doctor.userId,
      sourceAppointmentId: appt.id,
      actorUserId: A.ids.patientUser as string,
    });
    const path = `/api/v1/consultations/${appt.id}`;
    const pre = await as(A.users.doctor, 'get', path);
    expect(pre.status).toBe(200);
    expect(pre.body.data).toMatchObject({ appointment: { reason: 'Sore throat' }, note: null });

    const first = await as(A.users.doctor, 'put', path).send({ chiefComplaint: 'Sore throat for 3 days' });
    expect(first.status).toBe(200);
    expect(first.body.data.version).toBe(1);
    // Saving again without the version is refused (someone may have saved meanwhile).
    expect((await as(A.users.doctor, 'put', path).send({ diagnosis: 'x' })).body.error.code).toBe('VERSION_REQUIRED');
    const second = await as(A.users.doctor, 'put', path).send({ diagnosis: 'Pharyngitis', version: 1 });
    expect(second.body.data).toMatchObject({
      version: 2,
      chiefComplaint: 'Sore throat for 3 days',
      diagnosis: 'Pharyngitis',
    });
    expect((await as(A.users.doctor, 'put', path).send({ diagnosis: 'Other', version: 1 })).body.error.code).toBe(
      'STALE_VERSION',
    );

    const q1 = await as(A.users.doctor, 'post', `${path}/quick-note`).send({ note: 'Tonsils enlarged' });
    const q2 = await as(A.users.doctor, 'post', `${path}/quick-note`).send({ note: 'No fever' });
    expect(q2.status).toBe(200);
    expect(q1.body.data.examinationFindings).toMatch(/Tonsils enlarged$/);
    expect(q2.body.data.examinationFindings.split('\n')).toHaveLength(2);

    // Another doctor of the same hospital cannot write it.
    const other = await db.su.doctor.findUniqueOrThrow({ where: { id: A.ids.otherDoctor } });
    const otherSession = await (
      await import('./helpers/world.ts')
    ).sessionFor(db.su, other.userId as string, 'doctor', A.hospitalId);
    const foreign = await as(otherSession, 'put', path).send({ diagnosis: 'Hijack', version: 3 });
    expect([403, 404]).toContain(foreign.status);
    expect((await db.su.consultationNote.findUniqueOrThrow({ where: { appointmentId: appt.id } })).diagnosis).toBe(
      'Pharyngitis',
    );

    // Every read of the note is in the access audit with its basis.
    const audited = await db.su.accessAudit.count({ where: { resourceId: appt.id, decision: 'ALLOW' } });
    expect(audited).toBeGreaterThan(0);
  });
});

describe('staff and the transactional outbox (5.5)', () => {
  test('adding staff queues a sealed invite e-mail; a refused add queues nothing', async () => {
    const admin = A.users.hospital_admin;
    const before = await db.su.outboxEvent.count({ where: { topic: 'invite.email' } });
    const email = `nurse.${randomUUID().slice(0, 6)}@test.invalid`;
    const res = await as(admin, 'post', '/api/v1/staff')
      .set('Idempotency-Key', randomUUID())
      .send({ fullName: 'Synthetic Nurse', role: 'nurse', phone: '+919876543210', email });
    expect(res.status).toBe(201);
    const events = await db.su.outboxEvent.findMany({
      where: { topic: 'invite.email' },
      orderBy: { seq: 'desc' },
      take: 1,
    });
    expect(await db.su.outboxEvent.count({ where: { topic: 'invite.email' } })).toBe(before + 1);
    const payload = events[0]?.payload as { sealedToken: string; email: string };
    expect(payload.email).toBe(email);
    // The token is only stored sealed: the live invite's hash must not be derivable from the row.
    const invite = await db.su.userInvite.findFirstOrThrow({ where: { email }, orderBy: { createdAt: 'desc' } });
    expect(JSON.stringify(payload)).not.toContain(invite.tokenHash);
    const { open } = await import('../../src/platform/crypto/secretbox.ts');
    const { INVITE_CONTEXT } = await import('../../src/platform/outbox/outbox.ts');
    const token = open(Buffer.from(payload.sealedToken, 'base64'), INVITE_CONTEXT).toString('utf8');
    expect(token.length).toBeGreaterThan(20);

    // Same e-mail again → 409 and no new outbox row (the request rolled back).
    await db.su.user.create({
      data: {
        userId: `MV-X-${randomUUID().slice(0, 6)}`,
        role: 'nurse',
        email: `taken.${email}`,
        passwordHash: 'x'.repeat(60),
      },
    });
    const dup = await as(admin, 'post', '/api/v1/staff')
      .set('Idempotency-Key', randomUUID())
      .send({ fullName: 'Duplicate', role: 'nurse', phone: '+919876543211', email: `taken.${email}` });
    expect(dup.status).toBe(409);
    expect(await db.su.outboxEvent.count({ where: { topic: 'invite.email' } })).toBe(before + 1);
    expect(await db.su.hospitalStaff.count({ where: { fullName: 'Duplicate' } })).toBe(0);
  });

  test('deactivating a staff member ends the membership and revokes their sessions', async () => {
    const admin = A.users.hospital_admin;
    const nurse = A.users.nurse;
    const staff = await db.su.hospitalStaff.create({
      data: {
        hospitalId: A.hospitalId,
        userId: nurse.userId,
        fullName: 'Linked Nurse',
        role: 'nurse',
        phone: '+919811111111',
      },
    });
    const off = await as(admin, 'post', `/api/v1/staff/${staff.id}/deactivate`);
    expect(off.status).toBe(200);
    expect(off.body.data.isActive).toBe(false);
    expect((await as(nurse, 'get', '/api/v1/beds')).status).toBe(401);
    const membership = await db.su.hospitalMembership.findFirstOrThrow({
      where: { userId: nurse.userId, hospitalId: A.hospitalId },
    });
    expect(membership.status).toBe('ENDED');
    expect(await db.su.adminAudit.count({ where: { targetId: staff.id, action: 'staff.deactivate' } })).toBe(1);
    // Restore for later tests.
    expect((await as(admin, 'post', `/api/v1/staff/${staff.id}/reactivate`)).status).toBe(200);
    A.users.nurse = await (await import('./helpers/world.ts')).sessionFor(db.su, nurse.userId, 'nurse', A.hospitalId);
  });
});

describe('outbox drain (worker)', () => {
  test('delivers committed events once; failures back off and keep their error', async () => {
    const { drainOutbox } = await import('../../src/platform/outbox/drain.ts');
    const { notifyUser } = await import('../../src/platform/outbox/outbox.ts');
    const worker = (require('../../src/config/prisma.js') as { $unscoped: import('@prisma/client').PrismaClient })
      .$unscoped;
    // Leave earlier events (invites with no mail server configured here) out of the counts.
    await db.su.outboxEvent.updateMany({ where: { processedAt: null }, data: { processedAt: new Date() } });

    await notifyUser(db.su, {
      userId: A.users.patient.userId,
      type: 'info',
      title: 'Drain test',
      message: 'Synthetic notice',
    });
    await notifyUser(db.su, { userId: 'MV-NOBODY', type: 'info', title: 'Lost', message: 'No such user' });

    const first = await drainOutbox(worker);
    expect(first).toEqual({ delivered: 1, failed: 1 });
    expect(await db.su.notification.count({ where: { userId: A.users.patient.userId, title: 'Drain test' } })).toBe(1);

    const bad = await db.su.outboxEvent.findFirstOrThrow({ where: { processedAt: null } });
    expect(bad.attempts).toBe(1);
    expect(bad.lastError).toMatch(/unknown user/);
    expect(bad.availableAt.getTime()).toBeGreaterThan(Date.now());

    // Nothing is due now: a second pass delivers nothing and creates no duplicate.
    expect(await drainOutbox(worker)).toEqual({ delivered: 0, failed: 0 });
    expect(await db.su.notification.count({ where: { userId: A.users.patient.userId, title: 'Drain test' } })).toBe(1);
  });
});

describe('billing and payments (5.7, B-04, F-BE-1)', () => {
  const key = () => ({ 'Idempotency-Key': randomUUID() });
  const newInvoice = async (lines = [{ service: 'Consultation', qty: 1, unitPricePaise: 50000 }]) => {
    const patient = await db.su.patient.findUniqueOrThrow({ where: { id: A.ids.patient } });
    const res = await as(A.users.billing_staff, 'post', '/api/v1/invoices')
      .set(key())
      .send({ patientId: patient.uniquePatientId, lineItems: lines, gstRateBp: 1800 });
    expect(res.status).toBe(201);
    return res.body.data as { id: string; totalPaise: number; status: string; invoiceNumber: string };
  };

  test('totals are computed on the server in paise; a receptionist cannot settle money', async () => {
    const inv = await newInvoice([
      { service: 'Consultation', qty: 1, unitPricePaise: 50000 },
      { service: 'Dressing', qty: 3, unitPricePaise: 3333 },
    ]);
    // 50000 + 9999 = 59999; GST 18 % = 10799.82 → 10800 (half-up); total 70799.
    expect(inv).toMatchObject({ status: 'sent', totalPaise: 70799 });
    const r = await as(A.users.receptionist, 'post', `/api/v1/invoices/${inv.id}/payments`)
      .set(key())
      .send({ method: 'cash', reference: 'RB-1001' });
    expect(r.status).toBe(403);
    const other = await as(B.users.billing_staff, 'post', `/api/v1/invoices/${inv.id}/payments`)
      .set(key())
      .send({ method: 'cash', reference: 'RB-1001' });
    expect(other.status).toBe(404);
  });

  test('offline payment needs a reconcilable reference; concurrent settlements → exactly one', async () => {
    const inv = await newInvoice();
    const bad = await as(A.users.billing_staff, 'post', `/api/v1/invoices/${inv.id}/payments`)
      .set(key())
      .send({ method: 'upi', reference: 'abc' });
    expect(bad.status).toBe(400);
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        as(A.users.billing_staff, 'post', `/api/v1/invoices/${inv.id}/payments`)
          .set(key())
          .send({ method: 'upi', reference: `40123456789${i}` }),
      ),
    );
    expect(results.filter((r) => r.status === 200 || r.status === 201)).toHaveLength(1);
    for (const r of results.filter((x) => x.status >= 400)) expect(r.body.error.code).toBe('ALREADY_PAID');
    const captured = await db.su.invoicePayment.findMany({ where: { invoiceId: inv.id, status: 'captured' } });
    expect(captured).toHaveLength(1);
    expect(captured[0]?.amountPaise).toBe(inv.totalPaise);
  });

  test('online (mock) payment: signature always checked, replay is idempotent, refused in production', async () => {
    const inv = await newInvoice();
    const patient = A.users.patient;
    process.env.PAYMENTS_MODE = 'off';
    expect((await as(patient, 'post', '/api/v1/payments/orders').send({ invoiceId: inv.id })).status).toBe(503);
    process.env.PAYMENTS_MODE = 'mock';
    // Another patient cannot start paying it.
    expect((await as(B.users.patient, 'post', '/api/v1/payments/orders').send({ invoiceId: inv.id })).status).toBe(404);
    const order = await as(patient, 'post', '/api/v1/payments/orders').send({ invoiceId: inv.id });
    expect(order.status).toBe(201);
    expect(order.body.data).toMatchObject({ mode: 'mock', amountPaise: inv.totalPaise, keyId: null });
    const { orderId, test: t } = order.body.data;

    const forged = await as(patient, 'post', '/api/v1/payments/verify').send({
      invoiceId: inv.id,
      orderId,
      paymentId: t.paymentId,
      signature: 'f'.repeat(64),
    });
    expect(forged.body.error.code).toBe('INVALID_SIGNATURE');
    const swapped = await as(patient, 'post', '/api/v1/payments/verify').send({
      invoiceId: inv.id,
      orderId,
      paymentId: 'pay_test_other00',
      signature: t.signature,
    });
    expect(swapped.status).toBe(400);

    const ok = await as(patient, 'post', '/api/v1/payments/verify').send({
      invoiceId: inv.id,
      orderId,
      paymentId: t.paymentId,
      signature: t.signature,
    });
    expect(ok.status).toBe(200);
    expect(ok.body.data).toMatchObject({ test: true, invoice: { status: 'paid', paymentMethod: 'test' } });
    const replay = await as(patient, 'post', '/api/v1/payments/verify').send({
      invoiceId: inv.id,
      orderId,
      paymentId: t.paymentId,
      signature: t.signature,
    });
    expect(replay.status).toBe(200);
    expect(await db.su.invoicePayment.count({ where: { invoiceId: inv.id, status: 'captured' } })).toBe(1);

    const prod = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    const inv2 = await newInvoice();
    expect((await as(patient, 'post', '/api/v1/payments/orders').send({ invoiceId: inv2.id })).status).toBe(503);
    process.env.NODE_ENV = prod;
  });

  test('webhook: signed, applied once, amount-checked', async () => {
    const { createHmac } = await import('node:crypto');
    Object.assign(process.env, {
      PAYMENTS_MODE: 'razorpay',
      RAZORPAY_KEY_ID: 'rzp_test_synthetic',
      RAZORPAY_KEY_SECRET: randomUUID(),
      RAZORPAY_WEBHOOK_SECRET: randomUUID(),
    });
    const inv = await newInvoice();
    const orderId = `order_${randomUUID().slice(0, 12)}`;
    await db.su.invoicePayment.create({
      data: {
        invoiceId: inv.id,
        hospitalId: A.hospitalId,
        amountPaise: inv.totalPaise,
        method: 'razorpay',
        status: 'created',
        gatewayOrderId: orderId,
        recordedBy: A.users.patient.userId,
      },
    });
    const hook = (eventId: string, amount: number, secret = process.env.RAZORPAY_WEBHOOK_SECRET as string) => {
      const body = JSON.stringify({
        event: 'payment.captured',
        payload: { payment: { entity: { id: `pay_${eventId}`, order_id: orderId, amount } } },
      });
      return request(app as never)
        .post('/api/v1/payments/webhook/razorpay')
        .set('Content-Type', 'application/json')
        .set('X-Razorpay-Event-Id', eventId)
        .set('X-Razorpay-Signature', createHmac('sha256', secret).update(body).digest('hex'))
        .send(body);
    };
    expect((await hook('evt_forged', inv.totalPaise, 'wrong-secret')).status).toBe(401);
    expect((await hook('evt_short', inv.totalPaise - 1)).body.data.outcome).toBe('amount_mismatch');
    const first = await hook('evt_ok', inv.totalPaise);
    expect(first.body.data.outcome).toBe('captured');
    expect((await hook('evt_ok', inv.totalPaise)).body.data.outcome).toBe('duplicate');
    expect((await hook('evt_again', inv.totalPaise)).body.data.outcome).toBe('already_paid');
    const row = await db.su.invoice.findUniqueOrThrow({ where: { id: inv.id } });
    expect(row.status).toBe('paid');
    expect(
      await db.su.paymentWebhookEvent.count({ where: { eventId: { in: ['evt_ok', 'evt_short', 'evt_again'] } } }),
    ).toBe(3);
    process.env.PAYMENTS_MODE = 'off';
  });
});

describe('prescriptions (5.7, F-BE-3)', () => {
  test('consent gate, safety override with a recorded reason, idempotent issue, one per appointment, PDF', async () => {
    const doctor = A.users.doctor;
    const patient = await db.su.patient.update({
      where: { id: A.ids.patient },
      data: { healthInfo: { allergies: ['penicillin'] } },
    });
    const appt = await db.su.appointment.create({
      data: {
        patientId: patient.id,
        doctorId: A.ids.doctor as string,
        hospitalId: A.hospitalId,
        startsAt: new Date(Date.now() - 3_600_000),
        endsAt: new Date(Date.now() - 1_800_000),
        status: 'completed',
      },
    });
    const body = {
      patientId: patient.uniquePatientId,
      appointmentId: appt.id,
      medicines: [{ name: 'Penicillin V 250 mg', dose: '1 tab', frequency: 'TDS', duration: '5 days' }],
    };
    const issue = (b: object, k = randomUUID()) =>
      as(doctor, 'post', '/api/v1/prescriptions').set('Idempotency-Key', k).send(b);

    // A different hospital's doctor has no consent and no tenancy here.
    const foreign = await as(B.users.doctor, 'post', '/api/v1/prescriptions')
      .set('Idempotency-Key', randomUUID())
      .send(body);
    expect([403, 404]).toContain(foreign.status);

    await grantConsent(db.su, {
      patientId: patient.id,
      granteeUserId: doctor.userId,
      sourceAppointmentId: appt.id,
      actorUserId: A.ids.patientUser as string,
    });

    expect((await issue({ ...body, handwrittenImage: 'data:image/png;base64,AAAA' })).body.error.code).toBe(
      'HANDWRITTEN_UNAVAILABLE',
    );

    // Allergies not yet assessed: prescribing waits for the clinician's review (§7.0.2).
    const unassessed = await issue(body);
    expect(unassessed.status).toBe(422);
    expect(unassessed.body.error).toMatchObject({
      code: 'SAFETY_BLOCKED',
      details: { findings: [{ rule: 'allergy.not-assessed' }] },
    });
    const review = await as(doctor, 'post', '/api/v1/prescriptions/allergy-review').send({
      patientId: patient.id,
      outcome: 'KNOWN_ALLERGIES',
      add: [{ substanceText: 'Penicillin', reaction: 'Rash in childhood', severity: 'MILD' }],
    });
    expect(review.status).toBe(200);
    expect(review.body.data.allergyStatus).toBe('KNOWN_ALLERGIES');

    const warned = await issue(body);
    expect(warned.status).toBe(409);
    expect(warned.body.error.code).toBe('SAFETY_WARNINGS');
    expect(warned.body.error.details.warnings).toEqual(
      expect.arrayContaining([expect.objectContaining({ type: 'allergy', severity: 'hard_stop' })]),
    );
    expect((await issue({ ...body, overrideReason: 'too short' })).status).toBe(400);

    const key = randomUUID();
    const ok = await issue(
      { ...body, overrideReason: 'Allergy history is a childhood rash, re-challenged safely in 2024' },
      key,
    );
    expect(ok.status).toBe(201);
    const again = await issue(
      { ...body, overrideReason: 'Allergy history is a childhood rash, re-challenged safely in 2024' },
      key,
    );
    expect(again.body.data.id).toBe(ok.body.data.id);
    const stored = await db.su.prescription.findUniqueOrThrow({
      where: { id: ok.body.data.id },
      include: { overrides: true, items: true },
    });
    expect(stored).toMatchObject({
      status: 'ISSUED',
      registrationSnapshot: expect.objectContaining({ fullName: expect.any(String) }),
    });
    expect(stored.items.map((i) => i.drugText)).toEqual(['Penicillin V 250 mg']);
    // B-20: each overridden finding is its own append-only row with the reason and the actor.
    expect(stored.overrides.length).toBeGreaterThan(0);
    for (const o of stored.overrides)
      expect(o).toMatchObject({
        gate: 'ALLERGY',
        severity: 'hard_stop',
        reason: expect.stringContaining('childhood rash'),
        actorUserId: doctor.userId,
      });
    expect(
      await db.su.outboxEvent.count({
        where: { topic: 'notification', payload: { path: ['metadata', 'prescriptionId'], equals: ok.body.data.id } },
      }),
    ).toBe(1);

    // A second prescription for the same appointment (new key) → 409.
    const second = await issue({
      ...body,
      overrideReason: 'Allergy history is a childhood rash, re-challenged safely in 2024',
    });
    expect(second.body.error.code).toBe('ALREADY_PRESCRIBED');

    const pdf = await as(A.users.patient, 'get', `/api/v1/prescriptions/${ok.body.data.id}/pdf`);
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    // Another patient: not theirs.
    expect((await as(B.users.patient, 'get', `/api/v1/prescriptions/${ok.body.data.id}`)).status).toBe(404);
  });
});

describe('lab orders and records (5.7, 5.12)', () => {
  test('orders: consent-gated, catalogue snapshot, clinicians see only their own, status compare-and-set', async () => {
    const patient = await db.su.patient.findUniqueOrThrow({ where: { id: A.ids.patient } });
    const cat = await as(A.users.hospital_admin, 'post', '/api/v1/config/lab-tests').send({
      code: 'HB',
      name: 'Haemoglobin',
      pricePaise: 15000,
      turnaroundHours: 6,
    });
    const order = (who: Session, tests: object[]) =>
      as(who, 'post', '/api/v1/lab/orders')
        .set('Idempotency-Key', randomUUID())
        .send({ patientId: patient.uniquePatientId, tests });

    // The other doctor at the same hospital has no LAB consent for this patient.
    const other = await db.su.doctor.findUniqueOrThrow({ where: { id: A.ids.otherDoctor } });
    const otherSession = await (
      await import('./helpers/world.ts')
    ).sessionFor(db.su, other.userId as string, 'doctor', A.hospitalId);
    expect((await order(otherSession, [{ name: 'Urine routine' }])).status).toBe(403);

    await grantConsent(db.su, {
      patientId: patient.id,
      granteeUserId: A.users.doctor.userId,
      actorUserId: A.ids.patientUser as string,
    });
    const created = await order(A.users.doctor, [{ labTestId: cat.body.data.id }, { name: 'Peripheral smear' }]);
    expect(created.status).toBe(201);
    expect(created.body.data.tests).toEqual([
      { labTestId: cat.body.data.id, code: 'HB', name: 'Haemoglobin' },
      { labTestId: null, code: null, name: 'Peripheral smear' },
    ]);
    // A test from another hospital's catalogue is refused.
    const bCat = await as(B.users.hospital_admin, 'post', '/api/v1/config/lab-tests').send({
      code: 'BX',
      name: 'B only',
      pricePaise: 1,
      turnaroundHours: 1,
    });
    expect((await order(A.users.doctor, [{ labTestId: bCat.body.data.id }])).status).toBe(400);

    // Hospital-wide list: filtered per row by consent. No care-team grant yet → not listed.
    const listIds = async (who: Session) =>
      (await as(who, 'get', '/api/v1/lab/orders?limit=100')).body.data.map((o: { id: string }) => o.id);
    expect(await listIds(A.users.lab_technician)).not.toContain(created.body.data.id);
    const otherList = await as(otherSession, 'get', '/api/v1/lab/orders?limit=100');
    expect(otherList.body.data.map((o: { id: string }) => o.id)).not.toContain(created.body.data.id);

    // Lab staff act under the patient's care-team (hospital-level) grant, not the doctor's.
    const id = created.body.data.id;
    expect(
      (await as(A.users.lab_technician, 'post', `/api/v1/lab/orders/${id}/advance`).send({ from: 'ordered' })).body
        .error.code,
    ).toBe('CONSENT_REQUIRED');
    await grantConsent(db.su, {
      patientId: patient.id,
      granteeHospitalId: A.hospitalId,
      actorUserId: A.ids.patientUser as string,
    });
    expect(await listIds(A.users.lab_technician)).toContain(created.body.data.id);
    // Two technicians advance the same order at once: one wins, one gets STATUS_CHANGED.
    const [r1, r2] = await Promise.all([
      as(A.users.lab_technician, 'post', `/api/v1/lab/orders/${id}/advance`).send({ from: 'ordered' }),
      as(A.users.lab_technician, 'post', `/api/v1/lab/orders/${id}/advance`).send({ from: 'ordered' }),
    ]);
    expect([r1.status, r2.status].sort(), JSON.stringify([r1.body, r2.body])).toEqual([200, 409]);
    expect((await db.su.labOrder.findUniqueOrThrow({ where: { id } })).status).toBe('sample_collected');
    // A doctor cannot record results.
    expect(
      (await as(A.users.doctor, 'post', `/api/v1/lab/orders/${id}/advance`).send({ from: 'sample_collected' })).status,
    ).toBe(403);

    const upload = await as(A.users.lab_technician, 'post', `/api/v1/lab/orders/${id}/report`)
      .field('testName', 'Haemoglobin')
      .attach('file', Buffer.from('%PDF-1.4 synthetic'), { filename: 'r.pdf', contentType: 'application/pdf' });
    expect(upload.body.error.code).toBe('STATUS_CHANGED'); // the order is not completed yet (file flow: file-store.test.ts)
  });

  test('records: the patient’s own list; clinicians only with DOCUMENTS consent', async () => {
    const mine = await as(A.users.patient, 'get', '/api/v1/records');
    expect(mine.status).toBe(200);
    expect(Array.isArray(mine.body.data)).toBe(true);
    expect((await as(B.users.doctor, 'get', `/api/v1/records/patient/${A.ids.patient}`)).body.error.code).toBe(
      'CONSENT_REQUIRED',
    );
    const upload = await as(A.users.patient, 'post', '/api/v1/records')
      .field('category', 'report')
      .attach('file', Buffer.from('%PDF-1.4 synthetic'), { filename: 'x.pdf', contentType: 'application/pdf' });
    expect(upload.body.error.code).toBe('SCANNER_UNAVAILABLE'); // no clamd in this suite: uploads fail closed
  });
});

describe('consents (§3.4)', () => {
  test('summary shows only the categories the grant covers; concurrent revokes → exactly one', async () => {
    const patient = A.users.patient;
    const grant = (body: object) =>
      as(patient, 'post', '/api/v1/consents').set('Idempotency-Key', randomUUID()).send(body);
    expect((await grant({ doctorId: A.ids.doctor, categories: ['PSYCHOTHERAPY_NOTES', 'LAB'] })).status).toBe(400);
    expect((await grant({ doctorId: A.ids.doctor, expiresAt: '2020-01-01T00:00:00Z' })).status).toBe(400);
    expect((await grant({ doctorId: A.ids.doctor, hospitalId: A.hospitalId })).status).toBe(400);

    // Revoke every live grant this doctor holds, then grant ENCOUNTERS only.
    await db.su.consentGrant.updateMany({
      where: { patientId: A.ids.patient, revokedAt: null },
      data: { revokedAt: new Date(), revokedBy: 'test', revokeReason: 'test reset' },
    });
    const g = await grant({ doctorId: A.ids.doctor, categories: ['ENCOUNTERS'] });
    expect(g.status).toBe(201);
    const summary = await as(A.users.doctor, 'get', `/api/v1/consents/summary/${A.ids.patient}`);
    expect(summary.status).toBe(200);
    expect(summary.body.data.recentPrescriptions).toEqual({ shown: false, items: [] });
    expect(summary.body.data.recentLabReports.shown).toBe(false);
    expect(summary.body.data.vaultRecords.shown).toBe(false);

    const check = await as(A.users.doctor, 'get', `/api/v1/consents/check/${A.ids.patient}`);
    expect(check.body.data).toEqual({ hasConsent: true });

    const results = await Promise.all(
      Array.from({ length: 4 }, () => as(patient, 'post', `/api/v1/consents/${g.body.data.id}/revoke`).send({})),
    );
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(await db.su.consentEvent.count({ where: { grantId: g.body.data.id, type: 'REVOKED' } })).toBe(1);
    expect((await as(A.users.doctor, 'get', `/api/v1/consents/summary/${A.ids.patient}`)).status).toBe(403);

    // Another patient cannot touch this grant.
    expect((await as(B.users.patient, 'post', `/api/v1/consents/${g.body.data.id}/revoke`).send({})).status).toBe(404);
  });
});

describe('patient identity banner (8.4, B-42)', () => {
  test('consented clinician sees identity + allergy status; self-reported allergies never count as assessed', async () => {
    const patient = A.users.patient;
    await db.su.consentGrant.updateMany({
      where: { patientId: A.ids.patient, revokedAt: null },
      data: { revokedAt: new Date(), revokedBy: 'test', revokeReason: 'test reset' },
    });
    // Precondition: never assessed (an earlier test in this file records a review).
    await db.su.patient.update({
      where: { id: A.ids.patient },
      data: {
        healthInfo: { allergies: ['Penicillin'] },
        allergyStatus: 'NOT_YET_ASSESSED',
        allergyStatusRecordedAt: null,
        allergyStatusRecordedBy: null,
      },
    });
    const url = `/api/v1/patients/${A.ids.patient}/banner`;
    expect((await as(A.users.doctor, 'get', url)).status).toBe(403); // no consent yet

    const g = await as(patient, 'post', '/api/v1/consents')
      .set('Idempotency-Key', randomUUID())
      .send({ doctorId: A.ids.doctor });
    expect(g.status).toBe(201);
    const res = await as(A.users.doctor, 'get', url);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      id: A.ids.patient,
      allergyStatus: 'NOT_YET_ASSESSED',
      allergyStatusRecordedAt: null,
      patientReportedAllergies: ['Penicillin'],
      hospital: { id: A.hospitalId },
    });
    expect(res.body.data.uniquePatientId).toMatch(/^MV-/);

    // Another hospital's clinician cannot learn the patient exists.
    expect([403, 404]).toContain((await as(B.users.doctor, 'get', url)).status);

    // A recorded status must say who recorded it and when (DB CHECK).
    await expect(
      db.su.patient.update({ where: { id: A.ids.patient }, data: { allergyStatus: 'NO_KNOWN_ALLERGIES' } }),
    ).rejects.toThrow();

    await as(patient, 'post', `/api/v1/consents/${g.body.data.id}/revoke`).send({});
    expect((await as(A.users.doctor, 'get', url)).status).toBe(403);
  });
});

describe('pharmacy stock ledger (5.7, B-32) and claims (5.12)', () => {
  const key = () => ({ 'Idempotency-Key': randomUUID() });

  test('concurrent dispensing never goes below zero; every change is a ledger row', async () => {
    const ph = A.users.pharmacist;
    const item = await as(ph, 'post', '/api/v1/pharmacy/items')
      .set(key())
      .send({ name: 'Paracetamol 500 mg', openingQuantity: 10 });
    expect(item.status).toBe(201);
    expect(item.body.data.quantity).toBe(10);
    const id = item.body.data.id;
    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        as(ph, 'post', `/api/v1/pharmacy/items/${id}/movements`).set(key()).send({ kind: 'dispense', quantity: 3 }),
      ),
    );
    expect(results.filter((r) => r.status === 200)).toHaveLength(3);
    for (const r of results.filter((x) => x.status !== 200)) expect(r.body.error.code).toBe('INSUFFICIENT_STOCK');
    const row = await db.su.pharmacyItem.findUniqueOrThrow({ where: { id } });
    expect(row.quantity).toBe(1);
    const ledger = await db.su.pharmacyStockMovement.findMany({ where: { itemId: id } });
    expect(ledger.reduce((s, m) => s + m.quantityDelta, 0)).toBe(1);
    // Quantity cannot be written directly any more, and the ledger is append-only.
    expect(
      (await as(ph, 'put', `/api/v1/pharmacy/items/${id}`).send({ version: row.version, quantity: 99 })).status,
    ).toBe(400);
    await expect(
      db.su.$executeRawUnsafe(`DELETE FROM pharmacy_stock_movements WHERE "itemId" = '${id}'`),
    ).rejects.toThrow(/append-only/);
    // Removal needs zero stock.
    expect(
      (await as(ph, 'post', `/api/v1/pharmacy/items/${id}/remove`).send({ reason: 'Discontinued' })).body.error.code,
    ).toBe('STOCK_REMAINING');
  });

  test('controlled substances need patient, prescription and a different staff witness', async () => {
    const ph = A.users.pharmacist;
    const item = await as(ph, 'post', '/api/v1/pharmacy/items')
      .set(key())
      .send({ name: 'Tramadol 50 mg', controlled: true, openingQuantity: 20 });
    const id = item.body.data.id;
    const rx = await db.su.prescription.create({
      data: {
        id: `RX-${randomUUID().slice(0, 8)}`,
        patientId: A.ids.patient as string,
        doctorId: A.ids.doctor as string,
        hospitalId: A.hospitalId,
        medicines: [],
      },
    });
    const dispense = (extra: object) =>
      as(ph, 'post', `/api/v1/pharmacy/items/${id}/movements`)
        .set(key())
        .send({ kind: 'dispense', quantity: 2, ...extra });
    expect((await dispense({})).status).toBe(400);
    expect((await dispense({ prescriptionId: rx.id, witnessUserId: ph.userId })).status).toBe(400);
    expect((await dispense({ prescriptionId: rx.id, witnessUserId: B.users.nurse.userId })).status).toBe(400);
    const ok = await dispense({ prescriptionId: rx.id, witnessUserId: A.users.nurse.userId });
    expect(ok.status).toBe(200);
    expect(ok.body.data.movement).toMatchObject({
      quantityDelta: -2,
      balanceAfter: 18,
      patientId: A.ids.patient,
      prescriberDoctorId: A.ids.doctor,
      dispensedBy: ph.userId,
      witnessedBy: A.users.nurse.userId,
    });
  });

  test('claims follow the state machine; rejection needs a reason; amounts bounded', async () => {
    const billing = A.users.billing_staff;
    const c = await as(billing, 'post', '/api/v1/claims')
      .set(key())
      .send({ tpaName: 'Synthetic TPA', policyNumber: 'POL-0001', claimAmountPaise: 100000 });
    expect(c.status).toBe(201);
    const t = (body: object) => as(billing, 'post', `/api/v1/claims/${c.body.data.id}/transition`).send(body);
    expect((await t({ from: 'draft', to: 'approved' })).status).toBe(400);
    expect((await t({ from: 'draft', to: 'submitted' })).status).toBe(200);
    expect((await t({ from: 'draft', to: 'submitted' })).body.error.code).toBe('STATUS_CHANGED');
    expect((await t({ from: 'submitted', to: 'in_review' })).status).toBe(200);
    expect((await t({ from: 'in_review', to: 'rejected' })).status).toBe(400);
    expect(
      (
        await t({
          from: 'in_review',
          to: 'partially_approved',
          reason: 'Room rent capped',
          approvedAmountPaise: 150000,
        })
      ).status,
    ).toBe(400);
    const part = await t({
      from: 'in_review',
      to: 'partially_approved',
      reason: 'Room rent capped',
      approvedAmountPaise: 80000,
    });
    expect(part.body.data).toMatchObject({ status: 'partially_approved', approvedAmountPaise: 80000 });
    expect((await t({ from: 'partially_approved', to: 'settled' })).body.data.settledAt).toBeTruthy();
    // Another hospital cannot touch it.
    expect(
      (
        await as(B.users.billing_staff, 'post', `/api/v1/claims/${c.body.data.id}/transition`).send({
          from: 'settled',
          to: 'settled',
        })
      ).status,
    ).toBe(404);
  });
});

describe('appointments, doctors, patients (B-30, 5.8, 5.13)', () => {
  const key = () => ({ 'Idempotency-Key': randomUUID() });
  /** A weekday date ≥ 3 days ahead (Mon = 1). */
  const ahead = (dow: number) => {
    const d = new Date(Date.now() + 3 * 86_400_000);
    while (d.getUTCDay() !== dow) d.setUTCDate(d.getUTCDate() + 1);
    return d.toISOString().slice(0, 10);
  };

  test('booking only on a free grid slot; 8 concurrent bookings of one slot → exactly one', async () => {
    // Schedule: Wednesday 10:00–12:00, 30-minute slots.
    await as(A.users.doctor, 'put', `/api/v1/availability/${A.ids.doctor}`).send({
      schedule: [{ dayOfWeek: 3, startTime: '10:00', endTime: '12:00', slotDurationMinutes: 30 }],
    });
    const wed = ahead(3);
    const book = (who: Session, body: object) =>
      as(who, 'post', '/api/v1/appointments')
        .set(key())
        .send({ doctorId: A.ids.doctor, date: wed, reason: 'Follow-up visit', ...body });

    expect((await book(A.users.patient, { slotStart: '10:15' })).body.error.code).toBe('NOT_AVAILABLE');
    expect((await book(A.users.patient, { slotStart: '12:00' })).body.error.code).toBe('NOT_AVAILABLE');
    expect((await book(A.users.patient, { slotStart: '10:00', date: ahead(4) })).body.error.code).toBe('NOT_AVAILABLE');

    // Eight different patients race for 11:00.
    const racers = await Promise.all(
      Array.from({ length: 8 }, async (_, i) => {
        const u = await db.su.user.create({
          data: {
            userId: `MV-RACE-${randomUUID().slice(0, 6)}`,
            role: 'patient',
            email: `race${i}.${randomUUID().slice(0, 4)}@test.invalid`,
            pinHash: 'x'.repeat(60),
          },
        });
        await db.su.patient.create({
          data: { userId: u.userId, fullName: `Racer ${i}`, phone: `+919100000${String(i).padStart(3, '0')}` },
        });
        return (await import('./helpers/world.ts')).sessionFor(db.su, u.userId, 'patient', null);
      }),
    );
    const results = await Promise.all(racers.map((s) => book(s, { slotStart: '11:00' })));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    for (const r of results.filter((x) => x.status !== 201)) expect(r.body.error.code).toBe('SLOT_TAKEN');

    // The booked slot disappears from the free list; the winner's clinician holds the default consent.
    const free = await request(app as never).get(`/api/v1/availability/${A.ids.doctor}/slots?date=${wed}`);
    expect(free.body.data.slots.map((x: { slotStart: string }) => x.slotStart)).not.toContain('11:00');
    const winner = results.find((r) => r.status === 201)?.body.data;
    expect(winner).toMatchObject({ date: wed, slotStart: '11:00', slotEnd: '11:30', status: 'scheduled' });
    expect(winner.consentGrantId).toBeTruthy();

    // Status: compare-and-set; patients can only cancel; cancel twice → 409.
    const id = winner.id as string;
    expect(
      (
        await as(A.users.doctor, 'post', `/api/v1/appointments/${id}/status`).send({
          from: 'scheduled',
          to: 'confirmed',
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await as(A.users.doctor, 'post', `/api/v1/appointments/${id}/status`).send({
          from: 'scheduled',
          to: 'completed',
        })
      ).body.error.code,
    ).toBe('STATUS_CHANGED');
    const owner = racers[results.findIndex((r) => r.status === 201)] as Session;
    expect(
      (await as(owner, 'post', `/api/v1/appointments/${id}/status`).send({ from: 'confirmed', to: 'completed' }))
        .status,
    ).toBe(400);
    expect((await as(owner, 'post', `/api/v1/appointments/${id}/cancel`).send({})).status).toBe(200);
    expect((await as(owner, 'post', `/api/v1/appointments/${id}/cancel`).send({})).body.error.code).toBe(
      'NOT_CANCELLABLE',
    );
    // After cancelling, the slot is free again.
    expect((await book(A.users.patient, { slotStart: '11:00' })).status).toBe(201);
  }, 120_000);

  test('public directory shows approved doctors only, without contact details; patient list is consent-filtered', async () => {
    const dir = await request(app as never).get('/api/v1/doctors?limit=100');
    expect(dir.status).toBe(200);
    expect(JSON.stringify(dir.body)).not.toMatch(/"phone"|"email"|digitalSignature/);
    const mine = await as(A.users.doctor, 'get', `/api/v1/doctors/${A.ids.doctor}/patients?limit=100`);
    expect(mine.status).toBe(200);
    const ids = mine.body.data.map((p: { id: string }) => p.id);
    for (const pid of ids) {
      const ok = await db.su.$queryRaw<Array<{ id: string | null }>>`
        SELECT mv_consent_lookup(${pid}, ${A.users.doctor.userId}, ${A.hospitalId}, 'DEMOGRAPHICS'::"ConsentCategory",
                                 ARRAY['TREATMENT','CARE_COORDINATION']::"ConsentPurpose"[]) AS id`;
      expect(ok[0]?.id).toBeTruthy();
    }
    // Another doctor's list is not mine.
    expect((await as(A.users.doctor, 'get', `/api/v1/doctors/${A.ids.otherDoctor}/patients`)).status).toBe(404);
  });

  test('duplicate detection returns candidates (phone + DOB, or similar name) with minimal fields', async () => {
    await db.su.patient.create({
      data: { fullName: 'Ramesh Kumar Sharma', phone: '+919811122233', dob: new Date('1980-05-04') },
    });
    const exact = await as(
      A.users.receptionist,
      'get',
      '/api/v1/patients/duplicates?fullName=R%20K%20Sharma&phone=%2B919811122233&dob=1980-05-04',
    );
    expect(exact.status).toBe(200);
    expect(exact.body.data[0]).toMatchObject({
      fullName: 'Ramesh Kumar Sharma',
      matchedOn: 'phone_and_dob',
      phoneLast4: '2233',
      birthYear: 1980,
    });
    const similar = await as(
      A.users.receptionist,
      'get',
      '/api/v1/patients/duplicates?fullName=Ramesh%20Kumar%20Sharmaa',
    );
    expect(similar.body.data.map((c: { matchedOn: string }) => c.matchedOn)).toContain('name');
    expect(JSON.stringify(similar.body)).not.toContain('+919811122233');
  });

  test('notifications are the signed-in user’s own', async () => {
    const n = await db.su.notification.create({
      data: { userId: A.users.patient.userId, userType: 'patient', type: 'info', title: 'Hello', message: 'Synthetic' },
    });
    const mine = await as(A.users.patient, 'get', '/api/v1/notifications?unread=true');
    expect(mine.body.data.map((x: { id: string }) => x.id)).toContain(n.id);
    expect((await as(B.users.patient, 'post', `/api/v1/notifications/${n.id}/read`).send({})).status).toBe(404);
    expect((await as(A.users.patient, 'post', `/api/v1/notifications/${n.id}/read`).send({})).body.data.read).toBe(
      true,
    );
  });
});

describe('hospitals (5.12, 5.13)', () => {
  const key = () => ({ 'Idempotency-Key': randomUUID() });

  test('application: pending hospital, sealed admin invite and platform-admin notices; public status lookup', async () => {
    const before = await db.su.outboxEvent.count();
    const tag = randomUUID().slice(0, 6);
    const res = await request(app as never)
      .post('/api/v1/hospitals/applications')
      .send({
        name: `Synthetic Care ${tag}`,
        hospitalType: 'Multi-speciality',
        addressLine1: '1 Test Road',
        city: 'Pune',
        state: 'Maharashtra',
        pincode: '411001',
        phone: '+919822200011',
        email: `apply.${tag}@test.invalid`,
        registrationNumber: `REG-${tag}`,
        adminName: 'Synthetic Admin',
        adminEmail: `admin.${tag}@test.invalid`,
        adminPhone: `+9198${String(Date.now()).slice(-8)}`,
      });
    expect(res.status).toBe(201);
    expect(res.body.data.status).toBe('pending');
    expect(await db.su.outboxEvent.count()).toBeGreaterThan(before);
    const st = await request(app as never).get(`/api/v1/hospitals/applications/${res.body.data.id}`);
    expect(st.body.data).toMatchObject({ status: 'pending' });
    expect(JSON.stringify(st.body)).not.toContain('admin.');
    // The public directory lists approved hospitals only.
    const dir = await request(app as never).get('/api/v1/hospitals?limit=100');
    expect(dir.body.data.map((h: { id: string }) => h.id)).not.toContain(res.body.data.id);
  });

  test('profile edits are version-checked and audited; identity fields cannot be changed', async () => {
    const admin = A.users.hospital_admin;
    const me = (await as(admin, 'get', '/api/v1/hospitals/me')).body.data;
    expect((await as(admin, 'put', '/api/v1/hospitals/me').send({ version: me.version, name: 'Renamed' })).status).toBe(
      400,
    );
    const ok = await as(admin, 'put', '/api/v1/hospitals/me').send({ version: me.version, numberOfBeds: 42 });
    expect(ok.body.data.numberOfBeds).toBe(42);
    expect(
      (await as(admin, 'put', '/api/v1/hospitals/me').send({ version: me.version, numberOfBeds: 7 })).body.error.code,
    ).toBe('STALE_VERSION');
    expect(
      await db.su.adminAudit.count({ where: { action: 'hospital.update', targetId: A.hospitalId } }),
    ).toBeGreaterThan(0);
  });

  test('doctor registration with an explicit profession; suspension needs a reason and signs them out', async () => {
    const admin = A.users.hospital_admin;
    const tag = randomUUID().slice(0, 6);
    const reg = await as(admin, 'post', '/api/v1/hospitals/me/doctors')
      .set(key())
      .send({
        fullName: 'Synthetic Dietitian',
        email: `diet.${tag}@test.invalid`,
        phone: `+9197${String(Date.now()).slice(-8)}`,
        medicalCouncil: 'Indian Dietetic Association',
        medicalCouncilRegNo: `IDA-${tag}`,
        degree: 'MSc Nutrition',
        professionType: 'DIETITIAN',
        specialization: 'Clinical nutrition',
        consultationFeePaise: 50000,
        department: 'Nutrition',
      });
    expect(reg.status).toBe(201);
    // Pending until the doctor completes onboarding and the hospital verifies it (§7.0.1).
    expect(reg.body.data).toMatchObject({ professionType: 'DIETITIAN', status: 'pending_hospital', hasAccount: false });

    // Suspend the fixture doctor: reason required; sessions revoked.
    expect(
      (await as(admin, 'post', `/api/v1/hospitals/me/doctors/${A.ids.doctor}/status`).send({ active: false })).status,
    ).toBe(400);
    const off = await as(admin, 'post', `/api/v1/hospitals/me/doctors/${A.ids.doctor}/status`).send({
      active: false,
      reason: 'Licence renewal pending',
    });
    expect(off.body.data.status).toBe('suspended');
    expect((await as(A.users.doctor, 'get', '/api/v1/doctors/me')).status).toBe(401);
    expect(
      (await as(admin, 'post', `/api/v1/hospitals/me/doctors/${A.ids.doctor}/status`).send({ active: true })).body.data
        .status,
    ).toBe('approved');
    A.users.doctor = await (
      await import('./helpers/world.ts')
    ).sessionFor(db.su, A.users.doctor.userId, 'doctor', A.hospitalId);
    // Another hospital cannot touch this doctor.
    expect(
      (
        await as(B.users.hospital_admin, 'post', `/api/v1/hospitals/me/doctors/${A.ids.doctor}/status`).send({
          active: false,
          reason: 'not mine to do',
        })
      ).status,
    ).toBe(404);
  });

  test('walk-in: duplicates are offered before a new patient is created; walk-in needs a registered patient', async () => {
    const rec = A.users.receptionist;
    await db.su.patient.create({
      data: { fullName: 'Sunita Devi Verma', phone: '+919833344455', dob: new Date('1975-02-10') },
    });
    const dup = await as(rec, 'post', '/api/v1/hospitals/me/patients')
      .set(key())
      .send({ fullName: 'Sunita Devi Varma', phone: '+919811100000' });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('POSSIBLE_DUPLICATE');
    expect(dup.body.error.details.candidates[0].fullName).toBe('Sunita Devi Verma');
    const created = await as(rec, 'post', '/api/v1/hospitals/me/patients')
      .set(key())
      .send({ fullName: 'Sunita Devi Varma', phone: '+919811100000', confirmedNotDuplicate: true });
    expect(created.status).toBe(201);

    const date = new Date(Date.now() + 5.5 * 3600000 + 86_400_000).toISOString().slice(0, 10);
    expect(
      (
        await as(rec, 'post', '/api/v1/hospitals/me/appointments/walk-in')
          .set(key())
          .send({ patientId: 'MV-NOPE00000', doctorId: A.ids.doctor, date, time: '09:15' })
      ).status,
    ).toBe(404);
    const walk = await as(rec, 'post', '/api/v1/hospitals/me/appointments/walk-in')
      .set(key())
      .send({ patientId: created.body.data.uniquePatientId, doctorId: A.ids.doctor, date, time: '09:15' });
    expect(walk.status).toBe(201);
    expect(walk.body.data).toMatchObject({ status: 'walk_in', slotStart: '09:15' });
    const list = await as(rec, 'get', `/api/v1/hospitals/me/appointments?date=${date}`);
    expect(list.body.data.map((a: { id: string }) => a.id)).toContain(walk.body.data.id);
  });

  test('departments in use cannot be removed; notices reach staff through the outbox', async () => {
    const admin = A.users.hospital_admin;
    const d = await as(admin, 'post', '/api/v1/hospitals/me/departments').send({ name: 'Nutrition' });
    expect([201, 409]).toContain(d.status);
    const depts = (await as(admin, 'get', '/api/v1/hospitals/me/departments')).body.data;
    const nutrition = depts.find((x: { name: string }) => x.name === 'Nutrition');
    expect(nutrition.doctorCount).toBeGreaterThan(0);
    expect(
      (await as(admin, 'post', `/api/v1/hospitals/me/departments/${nutrition.id}/deactivate`)).body.error.code,
    ).toBe('DEPARTMENT_IN_USE');
    const notice = await as(admin, 'post', '/api/v1/hospitals/me/notices')
      .set(key())
      .send({ audience: 'all', title: 'Fire drill', message: 'Fire drill at 3 pm today.' });
    expect(notice.status).toBe(201);
    expect(notice.body.data.recipients).toBeGreaterThan(0);
    const compliance = await as(admin, 'get', '/api/v1/hospitals/me/compliance');
    expect(compliance.status, JSON.stringify(compliance.body)).toBe(200);
    expect(compliance.body.data.note).toMatch(/not a certification/);
  });
});

describe('platform administration (5.12)', () => {
  test('hospital decisions follow the state machine with reasons; hospital admins are told', async () => {
    const pa = A.users.platform_admin;
    const tag = randomUUID().slice(0, 6);
    const h = await db.su.hospital.create({
      data: {
        name: `Pending ${tag}`,
        email: `p.${tag}@test.invalid`,
        registrationNumber: `P-${tag}`,
        status: 'pending',
        adminEmail: `pa.${tag}@test.invalid`,
        adminName: 'Pending Admin',
      },
    });
    const decide = (body: object) => as(pa, 'post', `/api/v1/platform/hospitals/${h.id}/decision`).send(body);
    expect((await decide({ decision: 'reject' })).status).toBe(400);
    expect((await decide({ decision: 'suspend', reason: 'Not yet approved' })).body.error.code).toBe('STATUS_CHANGED');
    const ok = await decide({ decision: 'approve' });
    expect(ok.body.data.status).toBe('approved');
    // A lapsed (none here) application invite is replaced on approval.
    expect(await db.su.userInvite.count({ where: { email: `pa.${tag}@test.invalid`, hospitalId: h.id } })).toBe(1);
    expect((await decide({ decision: 'approve' })).body.error.code).toBe('STATUS_CHANGED');
    expect(await db.su.adminAudit.count({ where: { targetId: h.id, action: 'hospital.approve' } })).toBe(1);
    // A hospital admin cannot make platform decisions.
    expect(
      (
        await as(A.users.hospital_admin, 'post', `/api/v1/platform/hospitals/${h.id}/decision`).send({
          decision: 'suspend',
          reason: 'trying it',
        })
      ).status,
    ).toBe(403);
  });

  test('patient deactivation: step-up, a reason and the typed MediVault id; the account is signed out', async () => {
    const pa = A.users.platform_admin;
    const patient = await db.su.patient.findUniqueOrThrow({ where: { id: A.ids.patient } });
    const body = {
      active: false,
      reason: 'Duplicate account reported by the patient',
      confirmUniquePatientId: patient.uniquePatientId,
    };
    // A session without a recent step-up is refused.
    const { sessionFor } = await import('./helpers/world.ts');
    const noStepUp = await sessionFor(db.su, pa.userId, 'platform_admin', null, false);
    const stale = await as(noStepUp, 'post', `/api/v1/platform/patients/${patient.id}/status`).send(body);
    expect(stale.body.error.code).toBe('STEP_UP_REQUIRED');
    // So is one whose step-up is older than five minutes.
    await db.su.authSession.updateMany({
      where: { userId: pa.userId },
      data: { stepUpAt: new Date(Date.now() - 6 * 60_000) },
    });
    expect((await as(pa, 'post', `/api/v1/platform/patients/${patient.id}/status`).send(body)).body.error.code).toBe(
      'STEP_UP_REQUIRED',
    );
    await db.su.authSession.updateMany({ where: { userId: pa.userId }, data: { stepUpAt: new Date() } });
    const wrong = await as(pa, 'post', `/api/v1/platform/patients/${patient.id}/status`).send({
      ...body,
      confirmUniquePatientId: 'MV-WRONG',
    });
    expect(wrong.body.error.code).toBe('VALIDATION_FAILED');
    const off = await as(pa, 'post', `/api/v1/platform/patients/${patient.id}/status`).send(body);
    expect(off.body.data.isActive).toBe(false);
    expect((await as(A.users.patient, 'get', '/api/v1/patients/me')).status).toBe(401);
    // Restore.
    await as(pa, 'post', `/api/v1/platform/patients/${patient.id}/status`).send({
      ...body,
      active: true,
      reason: 'Restored after the test check',
    });
    await db.su.user.update({ where: { userId: A.users.patient.userId }, data: { isActive: true } });
    A.users.patient = await sessionFor(db.su, A.users.patient.userId, 'patient', null);
    // Platform administrators still cannot read the patient's records.
    expect((await as(pa, 'get', `/api/v1/records/patient/${patient.id}`)).status).toBe(403);
  });

  test('team: cannot change yourself; public stats are aggregates; the audit lists changes newest first', async () => {
    const sa = A.users.super_admin;
    expect((await as(sa, 'put', `/api/v1/platform/team/${sa.userId}`).send({ isActive: false })).status).toBe(400);
    const pub = await request(app as never).get('/api/v1/platform/public-stats');
    expect(Object.keys(pub.body.data).sort()).toEqual(['appointments', 'doctors', 'hospitals', 'patients']);
    const audit = await as(A.users.platform_admin, 'get', '/api/v1/platform/audit?limit=5');
    expect(audit.status).toBe(200);
    const ids = audit.body.data.map((r: { id: string }) => r.id);
    expect([...ids].sort().reverse()).toEqual(ids);
  });
});

describe('V6 contention on a single replica (brief §9)', () => {
  const key = () => ({ 'Idempotency-Key': randomUUID() });
  const patientSessions = async (n: number, prefix: string) => {
    const { sessionFor } = await import('./helpers/world.ts');
    const out: Session[] = [];
    for (let start = 0; start < n; start += 25) {
      const batch = await Promise.all(
        Array.from({ length: Math.min(25, n - start) }, async (_, j) => {
          const i = start + j;
          const u = await db.su.user.create({
            data: {
              // The index makes it unique; six random hex characters alone collided once in 200.
              userId: `MV-V6${prefix}-${i}-${randomUUID().slice(0, 6)}`.toUpperCase(),
              role: 'patient',
              email: `v6${prefix}${i}.${randomUUID().slice(0, 4)}@test.invalid`,
              pinHash: 'x'.repeat(60),
            },
          });
          await db.su.patient.create({
            data: {
              userId: u.userId,
              fullName: `V6 Patient ${prefix}${i}`,
              phone: `+91930${String(i).padStart(7, '0')}`,
            },
          });
          return sessionFor(db.su, u.userId, 'patient', null);
        }),
      );
      out.push(...batch);
    }
    return out;
  };

  test('200 concurrent bookings on 10 slots → exactly 10 appointments', async () => {
    await as(A.users.doctor, 'put', `/api/v1/availability/${A.ids.doctor}`).send({
      schedule: [{ dayOfWeek: 4, startTime: '09:00', endTime: '14:00', slotDurationMinutes: 30 }],
    });
    const d = new Date(Date.now() + 3 * 86_400_000);
    while (d.getUTCDay() !== 4) d.setUTCDate(d.getUTCDate() + 1);
    const thu = d.toISOString().slice(0, 10);
    const slots = Array.from(
      { length: 10 },
      (_, i) => `${String(9 + Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`,
    );
    const sessions = await patientSessions(200, 'B');
    const results = await Promise.all(
      sessions.map((s, i) =>
        as(s, 'post', '/api/v1/appointments')
          .set(key())
          .send({ doctorId: A.ids.doctor, date: thu, slotStart: slots[i % 10], reason: 'Contention test' }),
      ),
    );
    const created = results.filter((r) => r.status === 201);
    expect(created).toHaveLength(10);
    expect(new Set(created.map((r) => r.body.data.slotStart)).size).toBe(10);
    for (const r of results.filter((x) => x.status !== 201)) expect(r.body.error.code).toBe('SLOT_TAKEN');
    const from = new Date(`${thu}T00:00:00+05:30`);
    const to = new Date(from.getTime() + 86_400_000);
    expect(
      await db.su.appointment.count({
        where: { doctorId: A.ids.doctor, startsAt: { gte: from, lt: to }, status: { not: 'cancelled' } },
      }),
    ).toBe(10);
  }, 300_000);

  test('50 parallel admissions to one bed → exactly one', async () => {
    const ward = await as(A.users.hospital_admin, 'post', '/api/v1/beds/wards')
      .set(key())
      .send({ name: 'V6 Ward', type: 'general', totalBeds: 1 });
    const [bed] = (await as(A.users.nurse, 'get', `/api/v1/beds?wardId=${ward.body.data.id}`)).body.data as Array<{
      id: string;
    }>;
    const patients = await Promise.all(
      Array.from({ length: 50 }, (_, i) =>
        db.su.patient.create({ data: { fullName: `V6 Admit ${i}`, phone: `+91940${String(i).padStart(7, '0')}` } }),
      ),
    );
    const results = await Promise.all(
      patients.map((p) =>
        as(A.users.nurse, 'post', `/api/v1/beds/${bed?.id}/admit`)
          .set(key())
          .send({ patientId: p.uniquePatientId, reason: 'Observation' }),
      ),
    );
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    for (const r of results.filter((x) => x.status !== 200)) expect(r.body.error.code).toBe('BED_NOT_AVAILABLE');
    expect(await db.su.bedAdmission.count({ where: { bedId: bed?.id } })).toBe(1);
  }, 120_000);

  test('a double payment settles once (different keys and the same key)', async () => {
    const patient = await db.su.patient.findUniqueOrThrow({ where: { id: A.ids.patient } });
    const inv = (
      await as(A.users.billing_staff, 'post', '/api/v1/invoices')
        .set(key())
        .send({
          patientId: patient.uniquePatientId,
          lineItems: [{ service: 'Consultation', qty: 1, unitPricePaise: 50000 }],
          gstRateBp: 0,
        })
    ).body.data as { id: string };
    const pay = (k: string, ref: string) =>
      as(A.users.billing_staff, 'post', `/api/v1/invoices/${inv.id}/payments`)
        .set('Idempotency-Key', k)
        .send({ method: 'upi', reference: ref });
    const same = randomUUID();
    const results = await Promise.all([
      pay(randomUUID(), '501234567890'),
      pay(randomUUID(), '501234567891'),
      pay(same, '501234567892'),
      pay(same, '501234567892'),
    ]);
    expect(results.filter((r) => r.status < 300 && r.headers['idempotent-replayed'] !== 'true')).toHaveLength(1);
    expect(await db.su.invoicePayment.count({ where: { invoiceId: inv.id, status: 'captured' } })).toBe(1);
  });

  test('a double prescription submit stores one prescription', async () => {
    // Precondition: allergies assessed (the safety gates block an unassessed patient).
    await db.su.patient.update({
      where: { id: A.ids.patient },
      data: {
        allergyStatus: 'NO_KNOWN_ALLERGIES',
        allergyStatusRecordedAt: new Date(),
        allergyStatusRecordedBy: A.users.doctor.userId,
        healthInfo: {},
      },
    });
    await db.su.patientAllergy.updateMany({
      where: { patientId: A.ids.patient, active: true },
      data: { active: false, inactivatedBy: 'test', inactivatedAt: new Date(), inactivatedReason: 'test precondition' },
    });
    const appt = await db.su.appointment.create({
      data: {
        patientId: A.ids.patient as string,
        doctorId: A.ids.doctor as string,
        hospitalId: A.hospitalId,
        startsAt: new Date(Date.now() - 7_200_000),
        endsAt: new Date(Date.now() - 5_400_000),
        status: 'completed',
      },
    });
    await grantConsent(db.su, {
      patientId: A.ids.patient as string,
      granteeUserId: A.users.doctor.userId,
      sourceAppointmentId: appt.id,
      actorUserId: A.ids.patientUser as string,
    });
    const patient = await db.su.patient.findUniqueOrThrow({ where: { id: A.ids.patient } });
    const body = {
      patientId: patient.uniquePatientId,
      appointmentId: appt.id,
      medicines: [{ name: 'Paracetamol 500 mg', dose: '1 tab', frequency: 'TDS', duration: '3 days' }],
    };
    const issue = (k: string) =>
      as(A.users.doctor, 'post', '/api/v1/prescriptions').set('Idempotency-Key', k).send(body);
    const same = randomUUID();
    const results = await Promise.all([issue(same), issue(same), issue(randomUUID()), issue(randomUUID())]);
    const fresh = results.filter((r) => r.status === 201 && r.headers['idempotent-replayed'] !== 'true');
    expect(fresh).toHaveLength(1);
    expect(await db.su.prescription.count({ where: { appointmentId: appt.id } })).toBe(1);
  });
});

describe('code and notice delivery (5.10, B-50)', () => {
  test('a code that cannot be sent is a 503, except where the answer would reveal an account', async () => {
    // No mail provider is configured in this suite, so every send fails fast.
    const reg = await request(app as never)
      .post('/api/v1/auth/register/initiate')
      .send({ contactMethod: 'email', contactValue: `new.${randomUUID().slice(0, 6)}@test.invalid` });
    expect(reg.status).toBe(503);
    expect(reg.body.error.code).toBe('DELIVERY_UNAVAILABLE');
    const patientEmail = (await db.su.user.findUniqueOrThrow({ where: { userId: A.users.patient.userId } })).email;
    const known = await request(app as never)
      .post('/api/v1/auth/pin-reset/initiate')
      .send({ identifier: patientEmail });
    const unknown = await request(app as never)
      .post('/api/v1/auth/pin-reset/initiate')
      .send({ identifier: `nobody.${randomUUID().slice(0, 6)}@test.invalid` });
    expect(known.status).toBe(200);
    expect(unknown.status).toBe(200);
    expect(known.body.data.message).toBe(unknown.body.data.message);
  });
});

describe('worker reminders (B-50)', () => {
  test('medication reminders become outbox rows addressed by User.id; deleted reminders stay silent', async () => {
    const reminders = require('../../src/services/reminder.service.js') as {
      fireReminders: (at: Date) => Promise<number>;
    };
    // require (not import): the worker code and the Prisma proxy must share one requestTx instance.
    const { withSystemContext } =
      require('../../src/platform/db/system.ts') as typeof import('../../src/platform/db/system.ts');
    const { runInTx } =
      require('../../src/platform/db/requestTx.ts') as typeof import('../../src/platform/db/requestTx.ts');
    const worker = (require('../../src/config/prisma.js') as { $unscoped: import('@prisma/client').PrismaClient })
      .$unscoped;
    const base = {
      patientUserId: A.users.patient.userId,
      patientId: A.ids.patient as string,
      medicineName: 'Synthetic medicine',
      frequency: 'OD',
      reminderTimes: ['03:17'],
    };
    const live = await db.su.medicationReminder.create({ data: base });
    const gone = await db.su.medicationReminder.create({
      data: {
        ...base,
        deletedAt: new Date(),
        deletedBy: A.users.patient.userId,
        deleteReason: 'Stopped by the doctor',
      },
    });
    await withSystemContext(worker, 'test.reminders', (tx) =>
      runInTx(tx, () => reminders.fireReminders(new Date('2026-10-04T03:17:00+05:30'))),
    );
    const queued = (id: string) =>
      db.su.outboxEvent.findMany({
        where: { topic: 'notification', payload: { path: ['metadata', 'reminderId'], equals: id } },
      });
    const rows = await queued(live.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.payload).toMatchObject({ userId: A.users.patient.userId, sms: true });
    expect(await queued(gone.id)).toHaveLength(0);
  });
});

describe('OpenAPI 3.1 (5.14)', () => {
  test('served outside production and lists the builder routes with schemas', async () => {
    const res = await request(app as never).get('/api/v1/openapi.json');
    expect(res.status).toBe(200);
    expect(res.body.openapi).toBe('3.1.0');
    const op = res.body.paths['/api/v1/config/lab-tests'].post;
    expect(op['x-validated']).toBe(true);
    expect(op.requestBody.content['application/json'].schema.additionalProperties).toBe(false);
  });
});

// Last: it exhausts the "search" tier for this client.
describe('rate limiting (5.9)', () => {
  test('a tier answers 429 RATE_LIMITED with standard headers once exhausted', async () => {
    let limited: request.Response | null = null;
    for (let i = 0; i < 70 && !limited; i++) {
      const res = await request(app as never).get('/api/v1/config/specializations');
      if (res.status === 429) limited = res;
      else expect(res.status).toBe(200);
    }
    expect(limited).not.toBeNull();
    expect(limited?.body.error.code).toBe('RATE_LIMITED');
    expect(limited?.headers['ratelimit-policy'] ?? limited?.headers['ratelimit']).toBeDefined();
  }, 60_000);
});
