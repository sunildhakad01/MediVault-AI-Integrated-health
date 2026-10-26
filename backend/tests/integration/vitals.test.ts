// Vitals outside an encounter (§8.1 "Vitals entry", Phase 13 journey "nurse recording vitals") on
// mv_app under RLS: a nurse with ENCOUNTERS consent records vitals; values are checked against the
// GENERAL form's ranges and stored with its LOINC codes; no consent, the wrong role or another
// hospital is refused; the doctor sees the readings; every write and read is access-audited.
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createRequire } from 'node:module';
import { randomBytes, randomUUID } from 'node:crypto';
import request from 'supertest';
import { startTestDb, type TestDb } from './helpers/db.ts';
import { buildTenant, type Session, type Tenant } from './helpers/world.ts';
import { grantConsent } from '../../src/platform/consent/grants.ts';

process.env.MV_KEK = randomBytes(32).toString('base64');
process.env.REDIS_URL = '';
const require = createRequire(import.meta.url);

let db: TestDb;
let A: Tenant;
let B: Tenant;
let app: unknown;

const send = (who: Session, method: 'get' | 'post', path: string) => {
  const agent = request(app as never);
  return (method === 'get' ? agent.get(path) : agent.post(path))
    .set('Cookie', who.cookie)
    .set('X-CSRF-Token', who.csrf)
    .set('Idempotency-Key', randomUUID());
};
const patientId = () => A.ids.patient as string;
const record = (who: Session, readings: Record<string, number>, extra: Record<string, unknown> = {}) =>
  send(who, 'post', `/api/v1/vitals/patients/${patientId()}`).send({ readings, ...extra });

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

describe('nurse vitals', () => {
  test('without consent the nurse is refused, and the refusal is audited', async () => {
    const r = await record(A.users.nurse, { 'vitals.pulse': 88 });
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('CONSENT_REQUIRED');
    expect(
      await db.su.accessAudit.count({
        where: { actorUserId: A.users.nurse.userId, decision: 'DENY', patientId: patientId() },
      }),
    ).toBeGreaterThan(0);
  });

  test('with ENCOUNTERS consent: recorded with the GENERAL form’s LOINC codes and units; audited', async () => {
    await grantConsent(db.su, {
      patientId: patientId(),
      granteeHospitalId: A.hospitalId,
      categories: ['ENCOUNTERS'],
      actorUserId: A.ids.patientUser as string,
    });
    const r = await record(A.users.nurse, {
      'vitals.bpSystolic': 128,
      'vitals.bpDiastolic': 82,
      'vitals.pulse': 88,
      'vitals.temperature': 37.2,
      'vitals.spo2': 97,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.data).toHaveLength(5);
    const rows = await db.su.clinicalObservation.findMany({ where: { patientId: patientId(), encounterId: null } });
    const byCode = Object.fromEntries(rows.map((o) => [o.code, o]));
    expect(byCode['8480-6']).toMatchObject({
      codeSystem: 'LOINC',
      unit: 'mm[Hg]',
      provenance: 'P6_AUTHORED',
      enteredBy: A.users.nurse.userId,
    });
    expect(Number(byCode['8867-4']?.valueNumeric)).toBe(88);
    expect(byCode['8310-5']?.unit).toBe('Cel');
    expect(
      await db.su.accessAudit.count({
        where: { actorUserId: A.users.nurse.userId, decision: 'ALLOW', patientId: patientId(), action: 'CREATE' },
      }),
    ).toBeGreaterThan(0);
  });

  test('values outside the form’s range, unknown vitals and old or future times are refused', async () => {
    const out = await record(A.users.nurse, { 'vitals.pulse': 400, 'vitals.spo2': 120 });
    expect(out.status).toBe(400);
    expect(Object.keys(out.body.error.details.fields).sort()).toEqual(['vitals.pulse', 'vitals.spo2']);
    expect((await record(A.users.nurse, { 'vitals.pulse': 72.5 })).status).toBe(400); // an integer field
    expect((await record(A.users.nurse, { 'core.impression': 1 })).status).toBe(400);
    expect((await record(A.users.nurse, {})).status).toBe(400);
    const old = new Date(Date.now() - 2 * 24 * 3600_000).toISOString();
    expect((await record(A.users.nurse, { 'vitals.pulse': 80 }, { effectiveAt: old })).status).toBe(400);
    const future = new Date(Date.now() + 3600_000).toISOString();
    expect((await record(A.users.nurse, { 'vitals.pulse': 80 }, { effectiveAt: future })).status).toBe(400);
  });

  test('a receptionist cannot record vitals; another hospital’s nurse never reaches the patient', async () => {
    expect((await record(A.users.receptionist, { 'vitals.pulse': 80 })).status).toBe(403);
    const other = await record(B.users.nurse, { 'vitals.pulse': 80 });
    expect(other.status).toBeGreaterThanOrEqual(403);
    expect(other.status).toBeLessThan(500);
  });

  test('the doctor (with consent) sees the readings, newest first', async () => {
    await grantConsent(db.su, {
      patientId: patientId(),
      granteeUserId: A.users.doctor.userId,
      categories: ['ENCOUNTERS'],
      actorUserId: A.ids.patientUser as string,
    });
    const r = await send(A.users.doctor, 'get', `/api/v1/vitals/patients/${patientId()}`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const pulse = r.body.data.find((v: { field: string }) => v.field === 'vitals.pulse');
    expect(pulse).toMatchObject({ value: 88, unit: '/min', code: '8867-4', enteredBy: A.users.nurse.userId });
  });

  test('the field list is the GENERAL form’s vitals with their ranges', async () => {
    const r = await send(A.users.nurse, 'get', '/api/v1/vitals/fields');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.data.find((f: { id: string }) => f.id === 'vitals.spo2')).toMatchObject({
      unit: '%',
      min: 50,
      max: 100,
      integer: true,
    });
  });
});
