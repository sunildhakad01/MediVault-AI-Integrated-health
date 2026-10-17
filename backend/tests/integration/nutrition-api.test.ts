// Phase 10a: the Nutrition workspace through the API on mv_app (brief §7.1): a dietitian's
// encounter opens as NUTRITION; plans are drafted in it and published under the safety
// guards (unsafe goal, energy floor, eating-concern lockout); later versions need a reason
// and keep earlier ones intact and diffable; the patient sees the plan and logs weight
// (patient-reported); templates are cloned; the plan PDF is rendered in Hindi.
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
let encounterId = '';

const as = (who: Session, method: 'get' | 'post' | 'put', path: string) => {
  const agent = request(app as never);
  return agent[method](path)
    .set('Cookie', who.cookie)
    .set('X-CSRF-Token', who.csrf)
    .set('Idempotency-Key', randomUUID());
};
const doctor = () => A.users.doctor;
const planPath = () => `/api/v1/nutrition/encounters/${encounterId}/plan`;

const content = (over: Record<string, unknown> = {}) => ({
  pattern: 'JAIN',
  language: 'hi',
  targets: { energyKcal: 1300, proteinG: 60, goalWeightKg: 60 },
  meals: [
    { slot: 'BREAKFAST', time: '08:00', items: [{ food: 'पोहा', portion: 1, unit: 'katori', alternatives: ['उपमा'] }] },
    { slot: 'LUNCH', time: '13:00', items: [{ food: 'ज्वार की रोटी', portion: 2, unit: 'roti' }] },
  ],
  rules: [{ kind: 'RESTRICTION', text: 'तला हुआ भोजन कम करें' }],
  ...over,
});

async function saveEncounter(values: Record<string, unknown>) {
  const cur = (await as(doctor(), 'get', `/api/v1/encounters/${encounterId}`)).body.data;
  const res = await as(doctor(), 'put', `/api/v1/encounters/${encounterId}/draft`).send({
    version: cur.version,
    values: { ...cur.values, ...values },
  });
  expect(res.status).toBe(200);
  return res.body.data;
}

beforeAll(async () => {
  db = await startTestDb();
  process.env.DATABASE_URL = db.urlFor('mv_app');
  A = await buildTenant(db.su, 'A');
  B = await buildTenant(db.su, 'B');
  // The other clinicians work in the same workspace, so the isolation checks below reach the
  // tenant / author rules rather than stopping at WORKSPACE_MISMATCH (Phase 10f).
  await db.su.doctor.updateMany({
    where: { id: { in: [A.ids.doctor as string, B.ids.doctor as string] } },
    data: { specialization: 'Clinical Nutrition' },
  });
  await db.su.patient.update({
    where: { id: A.ids.patient as string },
    data: { dob: new Date('1986-03-01'), gender: 'female' },
  });
  const appt = await db.su.appointment.create({
    data: {
      patientId: A.ids.patient as string,
      doctorId: A.ids.doctor as string,
      hospitalId: A.hospitalId,
      startsAt: new Date('2026-11-09T04:00:00Z'),
      endsAt: new Date('2026-11-09T04:30:00Z'),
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

describe('nutrition workspace', () => {
  test("a dietitian's encounter opens in the NUTRITION workspace with its own form", async () => {
    const e = (await as(doctor(), 'get', `/api/v1/encounters/${encounterId}`)).body.data;
    expect(e).toMatchObject({ workspace: 'NUTRITION', type: 'NEW', form: { id: 'nutrition.encounter', version: 1 } });
    expect(e.obligations.missing).toEqual(
      expect.arrayContaining([
        'nutrition.goal',
        'vitals.weight',
        'nutrition.recall24h',
        'nutrition.dietPattern',
        'nutrition.foodDecisionMaker',
      ]),
    );
    const saved = await saveEncounter({
      'nutrition.goal': ['weight_loss'],
      'vitals.weight': 82,
      'vitals.height': 165,
      'nutrition.activityLevel': 'sedentary',
      'nutrition.waist': 94,
      'nutrition.hip': 104,
      'nutrition.eatingConcern': ['RESTRICTIVE_EATING_CONCERN'],
    });
    // 10·82 + 6.25·165 − 5·40 − 161 = 1490.25; × 1.2 = 1788.3
    expect(saved.computed).toMatchObject({
      'nutrition.bmr': { value: 1490 },
      'nutrition.tdee': { value: 1788 },
      'nutrition.whr': { value: 0.9 },
    });
    expect(saved.obligations.missing).toContain('nutrition.eatingConcernDecision');
  });

  test('an eating-disorder concern locks deficit plans until the decision is recorded', async () => {
    const draft = await as(doctor(), 'put', planPath()).send({ content: content() });
    expect(draft.status).toBe(200);
    expect(draft.body.data.basis).toMatchObject({
      tdeeKcal: 1788,
      eatingConcern: true,
      eatingConcernDecision: null,
      heightCm: 165,
    });
    expect(draft.body.data.findings.map((f: { rule: string }) => f.rule)).toEqual(['eating-concern-decision-required']);
    const refused = await as(doctor(), 'post', `${planPath()}/publish`).send({
      version: draft.body.data.draft.version,
    });
    expect(refused.status).toBe(422);
    expect(refused.body.error.code).toBe('PLAN_UNSAFE');

    await saveEncounter({ 'nutrition.eatingConcernDecision': 'REFER' });
    const referred = await as(doctor(), 'get', planPath());
    expect(referred.body.data.findings.map((f: { rule: string }) => f.rule)).toEqual(['eating-concern-refer']);
    await saveEncounter({
      'nutrition.eatingConcernDecision': 'CONTINUE_WITH_RATIONALE',
      'nutrition.eatingConcernRationale': 'Assessed by psychiatry; supervised, gradual loss agreed',
    });
    expect((await as(doctor(), 'get', planPath())).body.data.findings).toEqual([]);
  });

  test('goals below BMI 18.5 and targets below the energy floor are refused', async () => {
    let cur = (await as(doctor(), 'get', planPath())).body.data.draft;
    let res = await as(doctor(), 'put', planPath()).send({
      version: cur.version,
      content: content({ targets: { energyKcal: 1300, goalWeightKg: 45 } }),
    });
    expect(res.body.data.findings).toEqual([
      expect.objectContaining({
        rule: 'goal-below-bmi-18.5',
        severity: 'block',
        message: expect.stringContaining('50.4 kg'),
      }),
    ]);
    cur = res.body.data.draft;
    res = await as(doctor(), 'put', planPath()).send({
      version: cur.version,
      content: content({ targets: { energyKcal: 1100 } }),
    });
    expect(res.body.data.findings.map((f: { rule: string }) => f.rule)).toEqual(['energy-below-floor']);
    expect(
      (await as(doctor(), 'post', `${planPath()}/publish`).send({ version: res.body.data.draft.version })).body.error
        .code,
    ).toBe('PLAN_UNSAFE');
    cur = res.body.data.draft;
    res = await as(doctor(), 'put', planPath()).send({ version: cur.version, content: content() });
    expect(res.body.data.findings).toEqual([]);
  });

  let planId = '';
  test('publish v1; a second version needs a reason; v1 stays intact and the change is diffable', async () => {
    let cur = (await as(doctor(), 'get', planPath())).body.data;
    const v1 = await as(doctor(), 'post', `${planPath()}/publish`).send({ version: cur.draft.version });
    expect(v1.status).toBe(200);
    expect(v1.body.data).toMatchObject({ draft: null, current: { versionNo: 1, status: 'PUBLISHED' } });
    planId = v1.body.data.planId;
    const row = await db.su.nutritionDietPlanVersion.findFirstOrThrow({ where: { planId, versionNo: 1 } });
    expect(row.safety).toMatchObject({
      basis: { tdeeKcal: 1788, eatingConcernDecision: 'CONTINUE_WITH_RATIONALE' },
      findings: [],
    });
    expect(row.contentHash).toMatch(/^[0-9a-f]{64}$/);

    cur = (
      await as(doctor(), 'put', planPath()).send({
        content: content({ targets: { energyKcal: 1400, proteinG: 60, goalWeightKg: 60 } }),
      })
    ).body.data;
    expect(cur.draft).toMatchObject({ versionNo: 2, status: 'DRAFT' });
    const noReason = await as(doctor(), 'post', `${planPath()}/publish`).send({ version: cur.draft.version });
    expect(noReason.status).toBe(400);
    const v2 = await as(doctor(), 'post', `${planPath()}/publish`).send({
      version: cur.draft.version,
      reasonForChange: 'Energy raised: hunger and fatigue reported',
    });
    expect(v2.status).toBe(200);
    expect(v2.body.data.current).toMatchObject({
      versionNo: 2,
      reasonForChange: 'Energy raised: hunger and fatigue reported',
    });

    const first = await db.su.nutritionDietPlanVersion.findFirstOrThrow({ where: { planId, versionNo: 1 } });
    expect(first.status).toBe('SUPERSEDED');
    expect((first.content as { targets: { energyKcal: number } }).targets.energyKcal).toBe(1300);
    const list = await as(doctor(), 'get', `/api/v1/nutrition/plans/${planId}/versions`);
    expect(list.body.data.map((v: { versionNo: number; status: string }) => [v.versionNo, v.status])).toEqual([
      [1, 'SUPERSEDED'],
      [2, 'PUBLISHED'],
    ]);
    const diff = await as(doctor(), 'get', `/api/v1/nutrition/plans/${planId}/versions/2`);
    expect(diff.body.data.changes).toEqual([
      { path: 'targets.energyKcal', kind: 'changed', before: 1300, after: 1400 },
    ]);
  });

  test('the patient sees the current plan and logs weight and adherence as patient-reported', async () => {
    const mine = await as(A.users.patient, 'get', '/api/v1/nutrition/me');
    expect(mine.status).toBe(200);
    expect(mine.body.data.plan).toMatchObject({ planId, versionNo: 2, content: { pattern: 'JAIN', language: 'hi' } });
    expect(
      (await as(A.users.patient, 'post', '/api/v1/nutrition/me/log').send({ weightKg: 80.5, adherence: 7 })).body.data,
    ).toEqual({ recorded: 2 });
    const summary = await as(doctor(), 'get', `/api/v1/nutrition/patients/${A.ids.patient}/summary`);
    expect(summary.body.data.weights).toEqual([expect.objectContaining({ value: 80.5, source: 'patient-reported' })]);
    expect(summary.body.data.adherence).toEqual([expect.objectContaining({ value: 7, source: 'patient-reported' })]);
    expect(summary.body.data.plan.versionNo).toBe(2);
    // Other hospitals and other patients see nothing.
    expect((await as(B.users.doctor, 'get', `/api/v1/nutrition/plans/${planId}/versions`)).status).toBe(404);
    expect((await as(B.users.patient, 'get', `/api/v1/nutrition/plans/${planId}/versions`)).status).toBe(404);
  });

  test('templates are saved per hospital and cloned into a draft', async () => {
    const t = await as(doctor(), 'post', '/api/v1/nutrition/templates').send({
      name: 'Jain 1,400 kcal (clinic template)',
      content: content({ floorOverrideReason: 'not kept in templates' }),
    });
    expect(t.status).toBe(201);
    expect((await as(doctor(), 'get', '/api/v1/nutrition/templates')).body.data).toEqual([
      expect.objectContaining({ id: t.body.data.id, pattern: 'JAIN', energyKcal: 1300 }),
    ]);
    expect((await as(B.users.doctor, 'get', '/api/v1/nutrition/templates')).body.data).toEqual([]);
    const stored = await db.su.nutritionPlanTemplate.findUniqueOrThrow({ where: { id: t.body.data.id } });
    expect(stored.content).not.toHaveProperty('floorOverrideReason');
    const cloned = await as(doctor(), 'post', `${planPath()}/from-template`).send({ templateId: t.body.data.id });
    expect(cloned.body.data.draft).toMatchObject({ versionNo: 3, status: 'DRAFT', content: { pattern: 'JAIN' } });
  });

  test('the worker renders each published version as a Hindi PDF in the patient’s documents', async () => {
    const { drainOutbox } = await import('../../src/platform/outbox/drain.ts');
    const worker = (require('../../src/config/prisma.js') as { $unscoped: PrismaClient }).$unscoped;
    await db.su.outboxEvent.updateMany({
      where: { topic: { not: 'document.render' }, processedAt: null },
      data: { processedAt: new Date() },
    });
    expect(await drainOutbox(worker)).toEqual({ delivered: 2, failed: 0 });
    const docs = await db.su.clinicalDocument.findMany({
      where: { generatedKind: 'DIET_PLAN', sourceId: planId },
      orderBy: { sourceVersion: 'asc' },
      include: { file: true },
    });
    expect(docs.map((d) => [d.sourceVersion, d.sourceType, d.file.mimeType])).toEqual([
      [1, 'diet_plan', 'application/pdf'],
      [2, 'diet_plan', 'application/pdf'],
    ]);
    expect(docs[1]?.title).toMatch(/^Diet plan, \d{2} [A-Z][a-z]{2} \d{4} \(v2\)$/);
  });
});
