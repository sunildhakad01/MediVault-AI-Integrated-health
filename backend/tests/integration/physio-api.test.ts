// Phase 10b: the Physiotherapy workspace through the API on mv_app (brief §7.5 acceptance):
// a physiotherapist's encounter opens as PHYSIOTHERAPY; the assessment records precautions,
// red flags, a body chart and ROM/strength tables; exercise plans are published under the
// red-flag block and precaution-conflict checks; later versions need a reason and keep the
// earlier ones; signed precautions carry to the next session as banners; ROM and strength
// trend over sessions; the patient ticks home exercises (P4) and the clinician sees it as
// patient-reported; the plan PDF is rendered; DB guards keep versions and precautions intact.
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createRequire } from 'node:module';
import { randomBytes, randomUUID } from 'node:crypto';
import request from 'supertest';
import type { PrismaClient } from '@prisma/client';
import { startTestDb, type TestDb } from './helpers/db.ts';
import { buildTenant, type Session, type Tenant } from './helpers/world.ts';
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
const doctor = () => A.users.doctor;
const patientId = () => A.ids.patient as string;

async function newEncounter(startsAt: string) {
  const appt = await db.su.appointment.create({
    data: {
      patientId: patientId(),
      doctorId: A.ids.doctor as string,
      hospitalId: A.hospitalId,
      startsAt: new Date(startsAt),
      endsAt: new Date(new Date(startsAt).getTime() + 1_800_000),
      status: 'confirmed',
    },
  });
  const res = await as(doctor(), 'post', '/api/v1/encounters').send({ appointmentId: appt.id });
  expect(res.status).toBe(201);
  return res.body.data.id as string;
}

async function save(encounterId: string, values: Record<string, unknown>) {
  const cur = (await as(doctor(), 'get', `/api/v1/encounters/${encounterId}`)).body.data;
  const res = await as(doctor(), 'put', `/api/v1/encounters/${encounterId}/draft`).send({
    version: cur.version,
    values: { ...cur.values, ...values },
  });
  expect(res.status).toBe(200);
  return res.body.data;
}

async function sign(encounterId: string) {
  const path = `/api/v1/encounters/${encounterId}`;
  expect((await as(doctor(), 'post', `${path}/allergy-review`).send({ outcome: 'NO_KNOWN_ALLERGIES' })).status).toBe(
    200,
  );
  expect((await as(doctor(), 'post', `${path}/medication-review`).send({})).status).toBe(200);
  const version = (await as(doctor(), 'get', path)).body.data.version;
  const signed = await as(doctor(), 'post', `${path}/sign`).send({ version });
  expect(signed.body.error ?? null).toBeNull();
  expect(signed.status).toBe(200);
}

const lib = (key: string, over: Record<string, unknown> = {}) => {
  const base: Record<string, Record<string, unknown>> = {
    quad_set: {
      name: 'Static quadriceps',
      region: 'knee',
      category: 'STRENGTHENING',
      tags: [],
      sets: 1,
      reps: 10,
      holdS: 5,
      perDay: 2,
      daysPerWeek: 7,
    },
    heel_slide: {
      name: 'Heel slide',
      region: 'knee',
      category: 'ROM',
      tags: [],
      sets: 1,
      reps: 10,
      perDay: 2,
      daysPerWeek: 7,
    },
    wall_push_up: {
      name: 'Wall push-up',
      region: 'shoulder',
      category: 'STRENGTHENING',
      tags: ['UPPER_LIMB_LOAD'],
      sets: 2,
      reps: 10,
      perDay: 1,
      daysPerWeek: 5,
    },
    step_up: {
      name: 'Step-up',
      region: 'knee',
      category: 'FUNCTIONAL',
      tags: ['LOWER_LIMB_WEIGHT_BEARING'],
      sets: 2,
      reps: 10,
      perDay: 1,
      daysPerWeek: 5,
    },
  };
  return { libraryKey: key, ...base[key], setting: 'HOME', ...over };
};
const plan = (exercises: unknown[], over: Record<string, unknown> = {}) => ({
  goals: ['Walk to the market (500 m) without pain within 6 weeks'],
  exercises,
  modalities: [{ type: 'TENS', parameters: 'Conventional, 80 Hz, sensory level', durationMin: 15 }],
  ...over,
});

const ASSESSMENT = {
  'core.complaint': 'Left knee pain after a fall',
  'physio.functionalLimitations': 'Difficulty with stairs and squatting',
  'physio.goals': [{ goal: 'Climb one flight of stairs with a rail', targetDate: '2026-11-30', status: 'NOT_STARTED' }],
  'physio.precautions': [
    { type: 'STERNAL', until: '2027-01-31', details: 'CABG 6 weeks ago' },
    { type: 'WEIGHT_BEARING', weightBearing: 'PWB', weightBearingPct: 50, region: 'knee', side: 'LEFT' },
  ],
  'physio.redFlag.caudaEquina': 'NO',
  'physio.redFlag.cordCompression': 'NO',
  'physio.redFlag.fracture': 'YES',
  'physio.redFlag.infection': 'NO',
  'physio.redFlag.malignancy': 'NO',
  'physio.redFlag.inflammatory': 'NO',
  'physio.bodyChart': [
    {
      id: 'k1',
      kind: 'area',
      view: 'anterior',
      region: 'knee',
      side: 'LEFT',
      finding: 'PAIN',
      intensity: 7,
      x: 0.42,
      y: 0.72,
    },
  ],
  'vitals.pain': 6,
  'physio.rom': [
    { joint: 'knee', movement: 'flexion', side: 'LEFT', active: 80, passive: 90, endFeel: 'FIRM', painful: true },
    { joint: 'knee', movement: 'flexion', side: 'RIGHT', active: 135 },
  ],
  'physio.mmt': [
    { group: 'knee_extensors', side: 'LEFT', grade: '3+' },
    { group: 'knee_extensors', side: 'RIGHT', grade: '5' },
  ],
  'physio.tenMwtDistance': 6,
  'physio.tenMwtTime': 7.5,
  'core.followUp': { dueDate: '2026-10-20', purpose: 'Physiotherapy session' },
};

let first = '';
let second = '';
let planId = '';

beforeAll(async () => {
  db = await startTestDb();
  process.env.DATABASE_URL = db.urlFor('mv_app');
  A = await buildTenant(db.su, 'A');
  B = await buildTenant(db.su, 'B');
  // The other clinicians work in the same workspace, so the isolation checks below reach the
  // tenant / author rules rather than stopping at WORKSPACE_MISMATCH (Phase 10f).
  await db.su.doctor.updateMany({
    where: { id: { in: [A.ids.doctor as string, B.ids.doctor as string] } },
    data: { specialization: 'Physiotherapy' },
  });
  await db.su.patient.update({ where: { id: patientId() }, data: { dob: new Date('1970-05-10'), gender: 'male' } });
  await db.su.patientAllergy.updateMany({
    where: { patientId: patientId() },
    data: { active: false, inactivatedBy: 'fixture', inactivatedAt: new Date(), inactivatedReason: 'fixture reset' },
  });
  await grantConsent(db.su, {
    patientId: patientId(),
    granteeUserId: A.users.doctor.userId,
    actorUserId: A.ids.patientUser as string,
  });
  app = require('../../src/app.js');
  first = await newEncounter('2026-10-06T04:00:00Z');
}, 300_000);

afterAll(async () => {
  await db?.stop();
});

describe('physiotherapy workspace', () => {
  test("a physiotherapist's encounter opens in PHYSIOTHERAPY with the assessment obligations", async () => {
    const e = (await as(doctor(), 'get', `/api/v1/encounters/${first}`)).body.data;
    expect(e).toMatchObject({ workspace: 'PHYSIOTHERAPY', type: 'NEW', form: { id: 'physio.encounter', version: 1 } });
    expect(e.obligations.missing).toEqual(
      expect.arrayContaining([
        'physio.precautions',
        'physio.redFlag.fracture',
        'physio.bodyChart',
        'physio.rom',
        'physio.mmt',
        'physio.goals',
      ]),
    );
    // Structured values are validated: a movement must belong to its joint; a paired region needs a side.
    const bad = await save(first, {
      'physio.rom': [{ joint: 'knee', movement: 'abduction', side: 'LEFT', active: 10 }],
      'physio.bodyChart': [{ id: 'x', kind: 'pin', view: 'anterior', region: 'knee', finding: 'PAIN', x: 0.4, y: 0.7 }],
    });
    expect(bad.problems).toMatchObject({
      'physio.rom': 'row 1: movement does not belong to that joint',
      'physio.bodyChart': 'finding 1: Knee needs a side (left, right or both)',
    });
    const ok = await save(first, ASSESSMENT);
    expect(ok.problems).toEqual({});
    expect(ok.computed['physio.gaitSpeed']).toMatchObject({ value: 0.8, calcId: 'gait_speed' });
    expect(ok.obligations.missing).toEqual(['physio.redFlagDecision']);
  });

  test('a red flag blocks publishing until a decision; a precaution conflict needs a reason', async () => {
    const path = `/api/v1/physio/encounters/${first}/plan`;
    let res = await as(doctor(), 'put', path).send({
      content: plan([lib('quad_set'), lib('wall_push_up'), lib('step_up')]),
    });
    expect(res.status).toBe(200);
    expect(res.body.data.basis).toMatchObject({
      precautionSource: 'encounter',
      redFlags: { positive: ['fracture'], decision: null },
    });
    expect(res.body.data.basis.precautions.map((p: { text: string }) => p.text)).toEqual([
      'Sternal precautions: — CABG 6 weeks ago until 2027-01-31',
      'Weight-bearing restriction: PWB 50 % (left knee)',
    ]);
    expect(
      res.body.data.findings.map((f: { code: string; exerciseIndex?: number }) => [f.code, f.exerciseIndex ?? null]),
    ).toEqual([
      ['RED_FLAG_UNRESOLVED', null],
      ['PRECAUTION_CONFLICT', 1],
      ['PRECAUTION_CONFLICT', 2],
    ]);
    const refused = await as(doctor(), 'post', `${path}/publish`).send({ version: res.body.data.draft.version });
    expect(refused.status).toBe(422);
    expect(refused.body.error).toMatchObject({ code: 'PLAN_UNSAFE' });
    expect(refused.body.error.message).toContain('Fracture suspected');

    // Hold keeps it blocked; a decision to continue with a rationale clears the red flag.
    await save(first, { 'physio.redFlagDecision': 'REFERRED_HOLD_TREATMENT' });
    res = await as(doctor(), 'get', path);
    expect(res.body.data.findings[0]).toMatchObject({ code: 'RED_FLAG_HOLD', severity: 'BLOCK' });
    await save(first, {
      'physio.redFlagDecision': 'CLEARED_AFTER_ASSESSMENT',
      'physio.redFlagRationale': 'X-ray reviewed by orthopaedics: no fracture',
    });
    // Remove the step-up; keep the wall push-up with a reason (WARN, not blocking).
    res = await as(doctor(), 'put', path).send({
      version: res.body.data.draft.version,
      content: plan([
        lib('quad_set'),
        lib('wall_push_up', { conflictReason: 'Cardiac surgeon cleared light wall push-ups' }),
      ]),
    });
    expect(res.body.data.findings).toEqual([
      expect.objectContaining({ code: 'PRECAUTION_CONFLICT', severity: 'WARN' }),
    ]);
    const v1 = await as(doctor(), 'post', `${path}/publish`).send({ version: res.body.data.draft.version });
    expect(v1.status).toBe(200);
    expect(v1.body.data).toMatchObject({ draft: null, current: { versionNo: 1, status: 'PUBLISHED' } });
    planId = v1.body.data.planId;
    const row = await db.su.physioRehabPlanVersion.findFirstOrThrow({ where: { planId, versionNo: 1 } });
    expect(row.safety).toMatchObject({
      basis: { redFlags: { positive: ['fracture'], decision: 'CLEARED_AFTER_ASSESSMENT' } },
      findings: [expect.objectContaining({ severity: 'WARN' })],
    });
    expect(row.contentHash).toMatch(/^[0-9a-f]{64}$/);
  });

  test('signing makes the precautions the patient’s current set, carried as banners to the next session', async () => {
    await sign(first);
    const stored = await db.su.physioPrecaution.findMany({ where: { patientId: patientId(), endedAt: null } });
    expect(stored.map((p) => p.type).sort()).toEqual(['STERNAL', 'WEIGHT_BEARING']);
    second = await newEncounter('2026-10-13T04:00:00Z');
    const e = (await as(doctor(), 'get', `/api/v1/encounters/${second}`)).body.data;
    expect(e.type).toBe('FOLLOW_UP');
    expect(e.obligations.missing).toEqual(
      expect.arrayContaining(['physio.sessionTreatment', 'physio.sessionResponse']),
    );
    expect(e.obligations.missing).not.toContain('physio.precautions');
    // The session's plan view sees the signed precautions (record) and the cleared red flag.
    const view = await as(doctor(), 'get', `/api/v1/physio/encounters/${second}/plan`);
    expect(view.body.data.basis).toMatchObject({
      precautionSource: 'record',
      redFlags: { positive: ['fracture'], decision: 'CLEARED_AFTER_ASSESSMENT' },
    });
    expect(view.body.data.basis.precautions).toHaveLength(2);
    expect(view.body.data.current).toMatchObject({ versionNo: 1 });
  });

  test('a session updates the plan (reason required, v1 intact and diffable) and the precautions (ended, not deleted)', async () => {
    await save(second, {
      'core.complaint': 'Knee review',
      'physio.sessionTreatment': 'Knee mobilisation, quadriceps strengthening',
      'physio.sessionResponse': 'Less pain after the session',
      'vitals.pain': 3,
      'physio.adherence': 70,
      'physio.precautions': [{ type: 'STERNAL', until: '2027-01-31', details: 'CABG 6 weeks ago' }],
      'physio.rom': [
        { joint: 'knee', movement: 'flexion', side: 'LEFT', active: 105, passive: 115 },
        { joint: 'knee', movement: 'flexion', side: 'RIGHT', active: 135 },
      ],
      'physio.mmt': [
        { group: 'knee_extensors', side: 'LEFT', grade: '4-' },
        { group: 'knee_extensors', side: 'RIGHT', grade: '5' },
      ],
    });
    const path = `/api/v1/physio/encounters/${second}/plan`;
    const draft = await as(doctor(), 'put', path).send({
      content: plan([
        lib('quad_set', { reps: 15 }),
        lib('heel_slide'),
        lib('wall_push_up', { conflictReason: 'Cardiac surgeon cleared light wall push-ups' }),
      ]),
    });
    expect(draft.body.data.draft).toMatchObject({ versionNo: 2, status: 'DRAFT' });
    expect(
      (await as(doctor(), 'post', `${path}/publish`).send({ version: draft.body.data.draft.version })).status,
    ).toBe(400);
    const v2 = await as(doctor(), 'post', `${path}/publish`).send({
      version: draft.body.data.draft.version,
      reasonForChange: 'Progressed: more repetitions, knee range work added',
    });
    expect(v2.status).toBe(200);
    const v1row = await db.su.physioRehabPlanVersion.findFirstOrThrow({ where: { planId, versionNo: 1 } });
    expect(v1row.status).toBe('SUPERSEDED');
    expect((v1row.content as { exercises: Array<{ reps: number }> }).exercises[0]?.reps).toBe(10);
    const diff = await as(doctor(), 'get', `/api/v1/physio/plans/${planId}/versions/2`);
    expect(diff.body.data.changes.map((c: { path: string; kind: string }) => [c.path, c.kind])).toEqual([
      ['exercise.lib:quad_set', 'changed'],
      ['exercise.lib:heel_slide', 'added'],
    ]);
    await sign(second);
    const all = await db.su.physioPrecaution.findMany({ where: { patientId: patientId() }, orderBy: { type: 'asc' } });
    expect(all.map((p) => [p.type, p.endedAt === null])).toEqual([
      ['STERNAL', true],
      ['WEIGHT_BEARING', false],
    ]);
    expect(all[1]?.endReason).toMatch(/^Not listed in the assessment signed on \d{4}-\d{2}-\d{2}$/);
  });

  test('progress: pain, ROM and strength trend over sessions; adherence; goals; body chart', async () => {
    const s = (await as(doctor(), 'get', `/api/v1/physio/patients/${patientId()}/summary`)).body.data;
    expect(s.sessions).toBe(2);
    expect(s.plan).toMatchObject({ planId, versionNo: 2 });
    expect(s.precautions.map((p: { type: string }) => p.type)).toEqual(['STERNAL']);
    const pain = s.measures.find((m: { code: string }) => m.code === '72514-3');
    expect(pain.points.map((p: { value: number }) => p.value)).toEqual([6, 3]);
    expect(s.measures.find((m: { code: string }) => m.code === 'physio.gaitSpeed').points).toEqual([
      expect.objectContaining({ value: 0.8, source: 'clinic' }),
    ]);
    const leftFlex = s.rom.find((r: { key: string }) => r.key === 'knee|flexion|LEFT');
    expect(leftFlex).toMatchObject({ label: 'Knee flexion (left)' });
    expect(leftFlex.points.map((p: { active: number; passive: number }) => [p.active, p.passive])).toEqual([
      [80, 90],
      [105, 115],
    ]);
    const quads = s.strength.find((r: { key: string }) => r.key === 'knee_extensors|LEFT');
    expect(quads.points.map((p: { grade: string; value: number }) => [p.grade, p.value])).toEqual([
      ['3+', 3.33],
      ['4-', 3.67],
    ]);
    expect(s.goals).toEqual([
      { goal: 'Climb one flight of stairs with a rail', targetDate: '2026-11-30', status: 'NOT_STARTED' },
    ]);
    expect(s.chart.changes).toEqual([
      expect.objectContaining({ site: 'Knee (left)', finding: 'PAIN', kind: 'unchanged', before: 7, after: 7 }),
    ]);
  });

  test('the patient sees the home programme and ticks exercises; the clinician sees patient-reported adherence', async () => {
    const me = (await as(A.users.patient, 'get', '/api/v1/physio/me')).body.data;
    expect(me.plan).toMatchObject({ planId, versionNo: 2 });
    expect(me.plan.home.map((x: { name: string }) => x.name)).toEqual([
      'Static quadriceps',
      'Heel slide',
      'Wall push-up',
    ]);
    expect(me.precautions.map((p: { type: string }) => p.type)).toEqual(['STERNAL']);
    expect(me.doneToday).toEqual([]);
    const log = await as(A.users.patient, 'post', '/api/v1/physio/me/log').send({ done: [0, 2] });
    expect(log.body.data).toEqual({ adherencePct: 67, done: 2, of: 3 });
    expect((await as(A.users.patient, 'post', '/api/v1/physio/me/log').send({ done: [5] })).status).toBe(400);
    expect(
      (await as(A.users.patient, 'post', '/api/v1/physio/me/log').send({ date: '2020-01-01', done: [0] })).status,
    ).toBe(400);
    expect((await as(A.users.patient, 'get', '/api/v1/physio/me')).body.data.doneToday).toEqual([0, 2]);
    const s = (await as(doctor(), 'get', `/api/v1/physio/patients/${patientId()}/summary`)).body.data;
    const hep = s.measures.find((m: { code: string }) => m.code === 'physio.hepAdherence');
    expect(hep.points).toEqual([expect.objectContaining({ value: 67, source: 'patient-reported' })]);
    const clinic = s.measures.find((m: { code: string }) => m.code === 'physio.adherence');
    expect(clinic.points).toEqual([expect.objectContaining({ value: 70, source: 'clinic' })]);
    // Another hospital's clinician and another patient see nothing.
    expect((await as(B.users.doctor, 'get', `/api/v1/physio/plans/${planId}/versions`)).status).toBe(404);
    expect((await as(B.users.patient, 'get', `/api/v1/physio/plans/${planId}/versions`)).status).toBe(404);
    expect((await as(B.users.patient, 'get', '/api/v1/physio/me')).body.data.plan).toBeNull();
  });

  test('exercise library: generic exercises plus the hospital’s own, per hospital', async () => {
    const before = (await as(doctor(), 'get', '/api/v1/physio/exercises')).body.data;
    expect(before.reviewStatus).toBe('DRAFT_PENDING_CLINICAL_REVIEW');
    expect(before.exercises.length).toBeGreaterThanOrEqual(60);
    const own = await as(doctor(), 'post', '/api/v1/physio/exercises').send({
      name: 'Clinic stair drill',
      region: 'knee',
      category: 'FUNCTIONAL',
      tags: ['LOWER_LIMB_WEIGHT_BEARING'],
      dosage: { sets: 2, reps: 5 },
      instructions: 'Practise the clinic stairs with a rail, step-to pattern.',
    });
    expect(own.status).toBe(201);
    const after = (await as(doctor(), 'get', '/api/v1/physio/exercises')).body.data.exercises;
    expect(after).toEqual(
      expect.arrayContaining([expect.objectContaining({ customId: own.body.data.id, libraryKey: null })]),
    );
    const other = (await as(B.users.doctor, 'get', '/api/v1/physio/exercises')).body.data.exercises;
    expect(other.some((x: { customId: string | null }) => x.customId === own.body.data.id)).toBe(false);
    // Nurses do not write exercise plans or the library.
    expect((await as(A.users.nurse, 'post', '/api/v1/physio/exercises').send({})).status).toBe(403);
  });

  test('DB guards: published versions and precautions cannot be rewritten or deleted', async () => {
    const v2 = await db.su.physioRehabPlanVersion.findFirstOrThrow({ where: { planId, versionNo: 2 } });
    await expect(
      db.su.physioRehabPlanVersion.update({ where: { id: v2.id }, data: { reasonForChange: 'rewritten history' } }),
    ).rejects.toThrow(/immutable/);
    await expect(db.su.physioRehabPlanVersion.delete({ where: { id: v2.id } })).rejects.toThrow(/never deleted/);
    const p = await db.su.physioPrecaution.findFirstOrThrow({ where: { patientId: patientId(), endedAt: null } });
    await expect(db.su.physioPrecaution.update({ where: { id: p.id }, data: { details: 'changed' } })).rejects.toThrow(
      /can only be ended/,
    );
    await expect(db.su.physioPrecaution.delete({ where: { id: p.id } })).rejects.toThrow(/never deleted/);
    const ended = await db.su.physioPrecaution.findFirstOrThrow({
      where: { patientId: patientId(), endedAt: { not: null } },
    });
    await expect(
      db.su.physioPrecaution.update({ where: { id: ended.id }, data: { endReason: 'second thoughts' } }),
    ).rejects.toThrow(/can only be ended/);
  });

  test('the worker renders each plan version and the encounter summaries with tables', async () => {
    const { drainOutbox } = await import('../../src/platform/outbox/drain.ts');
    const worker = (require('../../src/config/prisma.js') as { $unscoped: PrismaClient }).$unscoped;
    await db.su.outboxEvent.updateMany({
      where: { topic: { not: 'document.render' }, processedAt: null },
      data: { processedAt: new Date() },
    });
    const r = await drainOutbox(worker);
    expect(r.failed).toBe(0);
    const docs = await db.su.clinicalDocument.findMany({
      where: { patientId: patientId(), generatedKind: { in: ['REHAB_PLAN', 'ENCOUNTER_SUMMARY'] } },
      orderBy: [{ generatedKind: 'asc' }, { sourceVersion: 'asc' }],
      include: { file: true },
    });
    expect(docs.filter((d) => d.generatedKind === 'REHAB_PLAN').map((d) => [d.sourceVersion, d.sourceType])).toEqual([
      [1, 'rehab_plan'],
      [2, 'rehab_plan'],
    ]);
    expect(docs.filter((d) => d.generatedKind === 'ENCOUNTER_SUMMARY')).toHaveLength(2);
    expect(docs.every((d) => d.file.mimeType === 'application/pdf')).toBe(true);
  });
});
