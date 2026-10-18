// Phase 9.3: the encounter lifecycle through the API on mv_app (brief §7.0.2–7.0.6):
// open → draft → carry-forward confirmations → sign (step-up, obligations, codes, sealed
// version, content hash) → patient and consented clinicians see the signed version →
// amend → v2 with a reason while v1 stays readable.
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createRequire } from 'node:module';
import { randomBytes, randomUUID } from 'node:crypto';
import request from 'supertest';
import { startTestDb, type TestDb } from './helpers/db.ts';
import { buildTenant, sessionFor, type Session, type Tenant } from './helpers/world.ts';
import { grantConsent } from '../../src/platform/consent/grants.ts';

process.env.MV_KEK = randomBytes(32).toString('base64');
process.env.REDIS_URL = ''; // empty = unset; Prisma's .env loading only fills missing variables
const require = createRequire(import.meta.url);

let db: TestDb;
let A: Tenant;
let B: Tenant;
let app: unknown;

const as = (who: Session, method: 'get' | 'post' | 'put', path: string) => {
  const agent = request(app as never);
  return agent[method](path)
    .set('Cookie', who.cookie)
    .set('X-CSRF-Token', who.csrf)
    .set('Idempotency-Key', randomUUID());
};

// The test database's terminology holds one concept; only its presence matters here.
const CODE = 'Z00.0';
const dx = { rank: 'PRIMARY', certainty: 'CONFIRMED', icd10Code: CODE, display: 'Fixture concept' };

async function newAppointment(t: Tenant, startsAt: string) {
  const appt = await db.su.appointment.create({
    data: {
      patientId: t.ids.patient as string,
      doctorId: t.ids.doctor as string,
      hospitalId: t.hospitalId,
      startsAt: new Date(startsAt),
      endsAt: new Date(new Date(startsAt).getTime() + 1_800_000),
      status: 'confirmed',
    },
  });
  await grantConsent(db.su, {
    patientId: t.ids.patient as string,
    granteeUserId: t.users.doctor.userId,
    sourceAppointmentId: appt.id,
    actorUserId: t.ids.patientUser as string,
  });
  return appt;
}

beforeAll(async () => {
  db = await startTestDb();
  process.env.DATABASE_URL = db.urlFor('mv_app');
  A = await buildTenant(db.su, 'A');
  B = await buildTenant(db.su, 'B');
  // The world's fixture allergy would make "no known allergies" impossible; this suite starts clean.
  await db.su.patientAllergy.updateMany({
    where: { patientId: A.ids.patient as string },
    data: { active: false, inactivatedBy: 'fixture', inactivatedAt: new Date(), inactivatedReason: 'fixture reset' },
  });
  app = require('../../src/app.js');
}, 300_000);

afterAll(async () => {
  await db?.stop();
});

describe('encounter lifecycle (General)', () => {
  let id = '';
  let version = 0;
  const path = () => `/api/v1/encounters/${id}`;

  test('the appointment doctor opens the encounter; opening again returns the same one', async () => {
    const appt = await newAppointment(A, '2026-11-03T04:00:00Z');
    const open = await as(A.users.doctor, 'post', '/api/v1/encounters').send({ appointmentId: appt.id });
    expect(open.status).toBe(201);
    expect(open.body.data).toMatchObject({
      status: 'DRAFT',
      workspace: 'GENERAL',
      type: 'NEW',
      form: { id: 'general.encounter', version: 1 },
      source: 'draft',
      obligations: { missing: ['core.complaint', 'core.diagnoses'] },
      carryForward: { allergyReview: null, medicationsReviewedAt: null },
    });
    id = open.body.data.id;
    version = open.body.data.version;
    const again = await as(A.users.doctor, 'post', '/api/v1/encounters').send({ appointmentId: appt.id });
    expect(again.body.data.id).toBe(id);
  });

  test('another doctor cannot open it, read the draft or edit it; hospital B gets 404', async () => {
    const other = await sessionFor(db.su, A.ids.user as string, 'doctor', A.hospitalId);
    // The other doctor holds an ENCOUNTERS consent (world fixture) — drafts stay private regardless.
    expect((await as(other, 'get', path())).status).toBe(404);
    expect((await as(other, 'put', `${path()}/draft`).send({ version, values: {} })).status).toBe(404);
    expect((await as(B.users.doctor, 'get', path())).status).toBe(404);
    expect((await as(A.users.patient, 'get', path())).status).toBe(404);
  });

  test('draft saves report problems without blocking and use the optimistic version', async () => {
    const stale = await as(A.users.doctor, 'put', `${path()}/draft`).send({ version: version + 5, values: {} });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('VERSION_CONFLICT');

    const save = await as(A.users.doctor, 'put', `${path()}/draft`).send({
      version,
      values: {
        'core.complaint': 'Fever for three days',
        'vitals.pulse': 72.5,
        'vitals.bmi': 99,
        'unknown.field': 'x',
      },
    });
    expect(save.status).toBe(200);
    expect(save.body.data.status).toBe('IN_PROGRESS');
    expect(save.body.data.values).toEqual({ 'core.complaint': 'Fever for three days', 'vitals.pulse': 72.5 });
    expect(save.body.data.problems).toEqual({ 'vitals.pulse': 'must be a whole number' });
    version = save.body.data.version;
  });

  test('signing needs step-up, then every required field, then the carry-forward confirmations', async () => {
    const noStepUp = await sessionFor(db.su, A.users.doctor.userId, 'doctor', A.hospitalId, false);
    const refused = await as(noStepUp, 'post', `${path()}/sign`).send({ version });
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe('STEP_UP_REQUIRED');

    const invalid = await as(A.users.doctor, 'post', `${path()}/sign`).send({ version });
    expect(invalid.status).toBe(422);
    expect(invalid.body.error).toMatchObject({
      code: 'INVALID_FIELDS',
      details: { fields: { 'vitals.pulse': 'must be a whole number' } },
    });

    let save = await as(A.users.doctor, 'put', `${path()}/draft`).send({
      version,
      values: { 'core.complaint': 'Fever for three days', 'vitals.pulse': 72 },
    });
    version = save.body.data.version;
    const missing = await as(A.users.doctor, 'post', `${path()}/sign`).send({ version });
    expect(missing.status).toBe(422);
    expect(missing.body.error).toMatchObject({ code: 'OBLIGATIONS_MISSING', details: { fields: ['core.diagnoses'] } });

    save = await as(A.users.doctor, 'put', `${path()}/draft`).send({
      version,
      values: {
        'core.complaint': 'Fever for three days',
        'vitals.pulse': 72,
        'vitals.weight': 60,
        'vitals.height': 165,
        'core.diagnoses': [dx],
        'core.plan': 'Fluids and rest',
        'core.followUp': { dueDate: '2026-11-10', purpose: 'Review fever' },
      },
      // Phase 11.11: the plan text came from an AI draft. A number and an empty field cannot be.
      aiAssisted: ['core.plan', 'vitals.pulse', 'core.impression'],
    });
    expect(save.body.data.status).toBe('READY_TO_SIGN');
    expect(save.body.data.aiAssisted).toEqual(['core.plan']);
    expect(save.body.data.computed['vitals.bmi']).toEqual({ value: 22, calcId: 'bmi', calcVersion: 1 });
    version = save.body.data.version;

    const noAllergy = await as(A.users.doctor, 'post', `${path()}/sign`).send({ version });
    expect(noAllergy.body.error.code).toBe('ALLERGY_REVIEW_REQUIRED');
  });

  test('allergy review: empty is never "no known allergies"; outcomes must match the list', async () => {
    const r = (body: object) => as(A.users.doctor, 'post', `${path()}/allergy-review`).send(body);
    expect((await r({ outcome: 'CONFIRMED_UNCHANGED' })).body.error.code).toBe('NOT_YET_ASSESSED');
    expect((await r({ outcome: 'KNOWN_ALLERGIES' })).body.error.code).toBe('NO_ALLERGIES_RECORDED');
    const withOne = await r({
      outcome: 'NO_KNOWN_ALLERGIES',
      add: [{ substanceText: 'Synthetic allergen', severity: 'MODERATE' }],
    });
    expect(withOne.status).toBe(409);
    expect(withOne.body.error.code).toBe('ALLERGIES_RECORDED');
    // The refused request rolled back: nothing was added.
    expect(await db.su.patientAllergy.count({ where: { patientId: A.ids.patient as string, active: true } })).toBe(0);
    const nka = await r({ outcome: 'NO_KNOWN_ALLERGIES' });
    expect(nka.status).toBe(200);
    expect(nka.body.data).toMatchObject({ allergyStatus: 'NO_KNOWN_ALLERGIES', activeAllergies: 0 });
    const patient = await db.su.patient.findUniqueOrThrow({ where: { id: A.ids.patient as string } });
    expect(patient.allergyStatus).toBe('NO_KNOWN_ALLERGIES');
  });

  test('medication review, then codes must exist in the terminology', async () => {
    const med = await as(A.users.doctor, 'post', `${path()}/medication-review`).send({
      add: [{ drugText: 'Synthetic external medicine', dose: '1 tablet daily', startedOn: '2026-09-01' }],
    });
    expect(med.status).toBe(200);
    expect(med.body.data.externalActive).toBe(1);
    version = (await as(A.users.doctor, 'get', path())).body.data.version;

    const unknown = await as(A.users.doctor, 'post', `${path()}/sign`).send({ version });
    expect(unknown.status).toBe(422);
    expect(unknown.body.error).toMatchObject({ code: 'UNKNOWN_CODE', details: { codes: [`ICD10 ${CODE}`] } });
  });

  test('sign → sealed version 1 with a content hash; computed BMI stored as P2', async () => {
    await db.su.terminologyConcept.create({
      data: { system: 'ICD10', code: CODE, version: 'fixture', display: 'Fixture concept' },
    });
    const signed = await as(A.users.doctor, 'post', `${path()}/sign`).send({ version });
    expect(signed.status).toBe(200);
    expect(signed.body.data).toMatchObject({
      versionNo: 1,
      contentHash: expect.stringMatching(/^[0-9a-f]{64}$/),
      encounter: { status: 'SIGNED', signedVersionNo: 1 },
      provenance: { P6_AUTHORED: 4, P6_AI_ASSISTED: 1, P5_SELECTED: 2, P2_COMPUTED: 1 },
    });
    version = signed.body.data.encounter.version;

    const enc = await db.su.encounter.findUniqueOrThrow({
      where: { id },
      include: { record: { include: { versions: true } } },
    });
    expect(enc.record?.versions).toHaveLength(1);
    expect(enc.record?.versions[0]).toMatchObject({ sealed: true, versionNo: 1, signatureMethod: 'STEP_UP_REAUTH_V1' });
    const obs = await db.su.clinicalObservation.findMany({ where: { encounterId: id }, orderBy: { code: 'asc' } });
    expect(obs.map((o) => [o.code, Number(o.valueNumeric), o.provenance])).toEqual([
      ['29463-7', 60, 'P6_AUTHORED'],
      ['39156-5', 22, 'P2_COMPUTED'],
      ['8302-2', 165, 'P6_AUTHORED'],
      ['8867-4', 72, 'P6_AUTHORED'],
    ]);
    expect(await db.su.followUp.count({ where: { encounterId: id, status: 'PLANNED' } })).toBe(1);
    // §7.0.8: computed values are stored with their calculator, version and input snapshot.
    const computedSection = await db.su.encounterSection.findFirstOrThrow({
      where: { encounterId: id, sectionKey: '_computed' },
    });
    expect(computedSection.content).toEqual({
      'vitals.bmi': { value: 22, calcId: 'bmi', calcVersion: 1, inputs: { weightKg: 60, heightCm: 165 } },
    });

    // Which fields were AI-assisted is part of the signed content.
    const ai = await db.su.encounterSection.findFirstOrThrow({
      where: { encounterId: id, sectionKey: '_ai_assistance' },
    });
    expect(ai.content).toEqual({ fields: ['core.plan'] });

    const again = await as(A.users.doctor, 'post', `${path()}/sign`).send({ version });
    expect(again.body.error.code).toBe('ALREADY_SIGNED');
  });

  test('the patient and a consented colleague see the signed version', async () => {
    const mine = await as(A.users.patient, 'get', path());
    expect(mine.status).toBe(200);
    expect(mine.body.data).toMatchObject({
      source: 'signed',
      values: { 'core.plan': 'Fluids and rest', 'core.diagnoses': [dx] },
    });
    const other = await sessionFor(db.su, A.ids.user as string, 'doctor', A.hospitalId);
    const colleague = await as(other, 'get', path());
    expect(colleague.status).toBe(200);
    expect(colleague.body.data.values['vitals.weight']).toBe(60);
    const list = await as(A.users.patient, 'get', `/api/v1/encounters/patient/${A.ids.patient}`);
    expect(list.body.data.map((e: { id: string }) => e.id)).toContain(id);
  });

  test('amend → version 2 with a reason; version 1 stays readable; the diff is per field', async () => {
    const noChange = await as(A.users.doctor, 'post', `${path()}/amend`).send({
      version,
      reason: 'Correcting the plan wording',
    });
    expect(noChange.body.error.code).toBe('NO_CHANGES');

    const draft = (await as(A.users.doctor, 'get', path())).body.data;
    const save = await as(A.users.doctor, 'put', `${path()}/draft`).send({
      version: draft.version,
      values: { ...draft.values, 'core.plan': 'Fluids, rest and paracetamol as advised' },
    });
    expect(save.body.data.status).toBe('SIGNED');
    // Until the amendment is signed, others still see version 1.
    expect((await as(A.users.patient, 'get', path())).body.data.values['core.plan']).toBe('Fluids and rest');

    const short = await as(A.users.doctor, 'post', `${path()}/amend`).send({
      version: save.body.data.version,
      reason: 'typo',
    });
    expect(short.status).toBe(400);
    const amend = await as(A.users.doctor, 'post', `${path()}/amend`).send({
      version: save.body.data.version,
      reason: 'Plan clarified after review',
    });
    expect(amend.status).toBe(200);
    expect(amend.body.data).toMatchObject({ versionNo: 2, encounter: { signedVersionNo: 2 } });

    const versions = await as(A.users.patient, 'get', `${path()}/versions`);
    expect(versions.body.data).toMatchObject([
      { versionNo: 1, amendmentReason: null, signedBy: 'Synthetic Doctor A' },
      { versionNo: 2, amendmentReason: 'Plan clarified after review' },
    ]);
    const v1 = await as(A.users.patient, 'get', `${path()}/versions/1`);
    expect(v1.body.data.values['core.plan']).toBe('Fluids and rest');
    const v2 = await as(A.users.patient, 'get', `${path()}/versions/2`);
    expect(v2.body.data.changes).toEqual([
      {
        id: 'core.plan',
        label: 'Plan',
        kind: 'changed',
        before: 'Fluids and rest',
        after: 'Fluids, rest and paracetamol as advised',
      },
    ]);
    const rows = await db.su.clinicalRecordVersion.findMany({
      where: { record: { encounterId: id } },
      orderBy: { versionNo: 'asc' },
    });
    expect(rows.map((r) => [r.versionNo, r.sealed, r.amendsVersionId])).toEqual([
      [1, true, null],
      [2, true, rows[0]?.id],
    ]);
    expect(rows[0]?.contentHash).not.toBe(rows[1]?.contentHash);
    // The unchanged follow-up plan was kept, not duplicated.
    expect(await db.su.followUp.count({ where: { encounterId: id } })).toBe(1);
  });

  test('the next encounter carries values with their dates, the last diagnosis and the reconciled medicines', async () => {
    const appt = await newAppointment(A, '2026-11-12T04:00:00Z');
    const open = await as(A.users.doctor, 'post', '/api/v1/encounters').send({ appointmentId: appt.id });
    expect(open.body.data.type).toBe('FOLLOW_UP');
    const ctx = await as(A.users.doctor, 'get', `/api/v1/encounters/${open.body.data.id}/context`);
    expect(ctx.status).toBe(200);
    expect(ctx.body.data).toMatchObject({
      patient: { allergyStatus: 'NO_KNOWN_ALLERGIES' },
      allergies: [],
      medications: {
        history: 'RECONCILED',
        external: [{ drugText: 'Synthetic external medicine', startedOn: '2026-09-01' }],
      },
      carried: { 'vitals.weight': { value: 60, unit: 'kg', stale: false }, 'vitals.pulse': { value: 72, stale: null } },
      previous: { id, diagnoses: ['Fixture concept'] },
    });
    // The new encounter's own draft is empty: observations are not carried in as fresh values.
    expect(open.body.data.values).toEqual({});
  });
});
