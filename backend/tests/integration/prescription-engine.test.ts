// Phase 9.4: the prescription engine through the API on mv_app (brief §7.0.9): structured
// drafts in an encounter, the five gates, issue with step-up and a persisted reason per
// overridden finding (B-20), drafts private to their prescriber, signing waits for drafts.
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
let app: unknown;
let encounterId = '';

const as = (who: Session, method: 'get' | 'post' | 'put', path: string) => {
  const agent = request(app as never);
  return agent[method](path)
    .set('Cookie', who.cookie)
    .set('X-CSRF-Token', who.csrf)
    .set('Idempotency-Key', randomUUID());
};
const doctor = () => A.users.doctor;

beforeAll(async () => {
  db = await startTestDb();
  process.env.DATABASE_URL = db.urlFor('mv_app');
  A = await buildTenant(db.su, 'A');
  // Start from an unassessed patient with no recorded allergies (the world adds one).
  await db.su.patientAllergy.updateMany({
    where: { patientId: A.ids.patient as string },
    data: { active: false, inactivatedBy: 'fixture', inactivatedAt: new Date(), inactivatedReason: 'fixture reset' },
  });
  const appt = await db.su.appointment.create({
    data: {
      patientId: A.ids.patient as string,
      doctorId: A.ids.doctor as string,
      hospitalId: A.hospitalId,
      startsAt: new Date('2026-11-05T04:00:00Z'),
      endsAt: new Date('2026-11-05T04:30:00Z'),
      status: 'confirmed',
    },
  });
  await grantConsent(db.su, {
    patientId: A.ids.patient as string,
    granteeUserId: A.users.doctor.userId,
    sourceAppointmentId: appt.id,
    actorUserId: A.ids.patientUser as string,
  });
  app = require('../../src/app.js');
  const open = await as(doctor(), 'post', '/api/v1/encounters').send({ appointmentId: appt.id });
  encounterId = open.body.data.id;
}, 300_000);

afterAll(async () => {
  await db?.stop();
});

const rules = (check: { findings: Array<{ rule: string; severity: string }> }) =>
  check.findings.filter((f) => f.rule !== 'dose.reference-unavailable').map((f) => [f.rule, f.severity]);

describe('prescription engine', () => {
  let rxId = '';
  let version = 0;

  test('a draft is checked at once; unassessed allergies block issue', async () => {
    const res = await as(doctor(), 'post', '/api/v1/prescriptions/drafts').send({
      encounterId,
      items: [
        {
          drugText: 'Amoxicillin',
          strength: '500 mg',
          form: 'capsule',
          dose: 500,
          doseUnit: 'mg',
          timesPerDay: 3,
          durationDays: 5,
        },
      ],
    });
    expect(res.status).toBe(201);
    expect(res.body.data.prescription).toMatchObject({
      status: 'DRAFT',
      encounterId,
      items: [{ drugText: 'Amoxicillin', prn: false }],
    });
    expect(rules(res.body.data.check)).toEqual([['allergy.not-assessed', 'blocked']]);
    expect(res.body.data.check.interactionCoverage).toBe('LIMITED');
    rxId = res.body.data.prescription.id;
    version = res.body.data.prescription.version;

    const again = await as(doctor(), 'post', '/api/v1/prescriptions/drafts').send({
      encounterId,
      items: [{ drugText: 'Paracetamol' }],
    });
    expect(again.body.error).toMatchObject({ code: 'DRAFT_EXISTS', details: { prescriptionId: rxId } });

    const blocked = await as(doctor(), 'post', `/api/v1/prescriptions/${rxId}/issue`).send({ version });
    expect(blocked.status).toBe(422);
    expect(blocked.body.error.code).toBe('SAFETY_BLOCKED');
  });

  test('drafts are private: the patient and other doctors get 404; they never appear in the patient list', async () => {
    expect((await as(A.users.patient, 'get', `/api/v1/prescriptions/${rxId}`)).status).toBe(404);
    const mine = await as(A.users.patient, 'get', '/api/v1/prescriptions/mine');
    expect(mine.body.data.map((r: { id: string }) => r.id)).not.toContain(rxId);
    const other = await sessionFor(db.su, A.ids.user as string, 'doctor', A.hospitalId);
    // Refused either way: no PRESCRIPTIONS consent (403), and it is not their draft (404).
    const edit = await as(other, 'put', `/api/v1/prescriptions/${rxId}/draft`).send({
      version,
      items: [{ drugText: 'X' }],
    });
    expect([403, 404]).toContain(edit.status);
    await grantConsent(db.su, {
      patientId: A.ids.patient as string,
      granteeUserId: A.ids.user as string,
      actorUserId: A.ids.patientUser as string,
    });
    const consented = await as(other, 'put', `/api/v1/prescriptions/${rxId}/draft`).send({
      version,
      items: [{ drugText: 'X' }],
    });
    expect(consented.status).toBe(404);
    expect((await db.su.prescription.findUniqueOrThrow({ where: { id: rxId } })).version).toBe(version);
  });

  test('a recorded allergy is a hard stop: a reason of 15+ characters and step-up, persisted per finding', async () => {
    const review = await as(doctor(), 'post', `/api/v1/encounters/${encounterId}/allergy-review`).send({
      outcome: 'KNOWN_ALLERGIES',
      add: [{ substanceText: 'Amoxicillin', reaction: 'Urticaria', severity: 'MODERATE' }],
    });
    expect(review.status).toBe(200);
    const check = await as(doctor(), 'get', `/api/v1/prescriptions/${rxId}/check`);
    expect(rules(check.body.data)).toEqual([['allergy.substance', 'hard_stop']]);
    const findingId = check.body.data.findings[0].id;

    const noReason = await as(doctor(), 'post', `/api/v1/prescriptions/${rxId}/issue`).send({ version });
    expect(noReason.status).toBe(409);
    expect(noReason.body.error).toMatchObject({
      code: 'OVERRIDE_REQUIRED',
      details: { findings: [{ id: findingId }] },
    });
    const short = await as(doctor(), 'post', `/api/v1/prescriptions/${rxId}/issue`).send({
      version,
      overrides: { [findingId]: 'tolerated' },
    });
    expect(short.body.error.code).toBe('OVERRIDE_REQUIRED');

    const stale = await sessionFor(db.su, A.users.doctor.userId, 'doctor', A.hospitalId, false);
    const noStepUp = await as(stale, 'post', `/api/v1/prescriptions/${rxId}/issue`).send({
      version,
      overrides: { [findingId]: 'Desensitised under allergist care in 2025' },
    });
    expect(noStepUp.body.error.code).toBe('STEP_UP_REQUIRED');

    const issued = await as(doctor(), 'post', `/api/v1/prescriptions/${rxId}/issue`).send({
      version,
      overrides: { [findingId]: 'Desensitised under allergist care in 2025' },
    });
    expect(issued.status).toBe(200);
    expect(issued.body.data).toMatchObject({
      status: 'ISSUED',
      items: [
        { drugText: 'Amoxicillin', strength: '500 mg', dose: 500, doseUnit: 'mg', timesPerDay: 3, durationDays: 5 },
      ],
      overrides: [
        {
          gate: 'ALLERGY',
          rule: 'allergy.substance',
          severity: 'hard_stop',
          reason: 'Desensitised under allergist care in 2025',
        },
      ],
    });
    const row = await db.su.prescription.findUniqueOrThrow({
      where: { id: rxId },
      include: { overrides: true, items: true },
    });
    expect(row.issuedAt).not.toBeNull();
    expect(row.registrationSnapshot).toMatchObject({
      fullName: 'Synthetic Doctor A',
      hospitalName: 'Synthetic Hospital A',
    });
    expect(row.overrides[0]?.actorUserId).toBe(A.users.doctor.userId);
    // Issued rows are immutable, and the override reason cannot be rewritten.
    await expect(
      db.su.prescriptionOverride.update({
        where: { id: row.overrides[0]?.id as string },
        data: { reason: 'Rewritten reason text here' },
      }),
    ).rejects.toThrow(/append-only/);
    // The patient now sees it, with readable medicines.
    const mine = await as(A.users.patient, 'get', '/api/v1/prescriptions/mine');
    expect(mine.body.data.find((r: { id: string }) => r.id === rxId)?.medicines).toEqual([
      { name: 'Amoxicillin 500 mg capsule', dose: '500 mg', frequency: '3 times a day', duration: '5 days' },
    ]);
    expect(
      (await as(doctor(), 'post', `/api/v1/prescriptions/${rxId}/issue`).send({ version: version + 1 })).body.error
        .code,
    ).toBe('NOT_A_DRAFT');
  });

  test('interaction with a reconciled medicine, duplicates, and per-kg dosing without a weight', async () => {
    await as(doctor(), 'post', `/api/v1/encounters/${encounterId}/medication-review`).send({
      add: [{ drugText: 'Warfarin 5 mg' }],
    });
    const res = await as(doctor(), 'post', '/api/v1/prescriptions/drafts').send({
      encounterId,
      items: [
        { drugText: 'Ibuprofen', strength: '400 mg' },
        { drugText: 'Naproxen', strength: '250 mg' },
        { drugText: 'Paracetamol syrup', dose: 15, doseUnit: 'mg/kg', timesPerDay: 4, intervalHours: 8 },
      ],
    });
    expect(rules(res.body.data.check)).toEqual([
      ['interaction.warfarin+nsaid', 'major'],
      ['interaction.warfarin+nsaid', 'major'],
      ['duplicate.class.nsaid', 'major'],
      ['dose.weight-required', 'blocked'],
      ['dose.frequency-inconsistent', 'blocked'],
    ]);
    rxId = res.body.data.prescription.id;
    version = res.body.data.prescription.version;

    // A weight in the encounter's working copy satisfies the per-kg rule; fix the frequency.
    const enc = (await as(doctor(), 'get', `/api/v1/encounters/${encounterId}`)).body.data;
    await as(doctor(), 'put', `/api/v1/encounters/${encounterId}/draft`).send({
      version: enc.version,
      values: { ...enc.values, 'vitals.weight': 18 },
    });
    const edited = await as(doctor(), 'put', `/api/v1/prescriptions/${rxId}/draft`).send({
      version,
      items: [
        { drugText: 'Ibuprofen', strength: '400 mg' },
        { drugText: 'Paracetamol syrup', dose: 15, doseUnit: 'mg/kg', timesPerDay: 4 },
      ],
    });
    expect(rules(edited.body.data.check)).toEqual([['interaction.warfarin+nsaid', 'major']]);
    version = edited.body.data.prescription.version;
  });

  test('signing waits for the draft; a discarded draft is kept as CANCELLED', async () => {
    const enc = (await as(doctor(), 'get', `/api/v1/encounters/${encounterId}`)).body.data;
    await db.su.terminologyConcept.create({
      data: { system: 'ICD10', code: 'Z00.0', version: 'fixture', display: 'Fixture concept' },
    });
    const saved = await as(doctor(), 'put', `/api/v1/encounters/${encounterId}/draft`).send({
      version: enc.version,
      values: {
        ...enc.values,
        'core.complaint': 'Joint pain',
        'core.diagnoses': [{ rank: 'PRIMARY', certainty: 'CONFIRMED', icd10Code: 'Z00.0', display: 'Fixture concept' }],
      },
    });
    const pending = await as(doctor(), 'post', `/api/v1/encounters/${encounterId}/sign`).send({
      version: saved.body.data.version,
    });
    expect(pending.body.error.code).toBe('PRESCRIPTION_PENDING');
    // The rx.weightBasedDrug rule made weight mandatory for this encounter — it is recorded.
    expect(saved.body.data.obligations.missing).toEqual([]);

    const cancelled = await as(doctor(), 'post', `/api/v1/prescriptions/${rxId}/cancel`).send({ version });
    expect(cancelled.body.data.status).toBe('CANCELLED');
    expect(await db.su.prescription.count({ where: { id: rxId } })).toBe(1);
    const signed = await as(doctor(), 'post', `/api/v1/encounters/${encounterId}/sign`).send({
      version: saved.body.data.version,
    });
    expect(signed.status).toBe(200);
  });
});
