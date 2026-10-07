// Phase 10e: the Dentistry workspace through the API on mv_app (brief §7.3 acceptance):
// habit-driven OSMF screen; space-infection escalation; odontogram versions (N+1 never mutates
// N, frozen once signed, diff between versions); periodontal summary and stage / grade
// suggestions; local-anaesthetic hard stop (weight required; no override; rechecked at signing);
// procedures voided, never deleted; Dental Rx template and snapshot; tooth-linked radiographs;
// the clinician's summary and the patient's plan.
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createRequire } from 'node:module';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:net';
import request from 'supertest';
import sharp from 'sharp';
import type { PrismaClient } from '@prisma/client';
import { startTestDb, type TestDb } from './helpers/db.ts';
import { buildTenant, sessionFor, type Session, type Tenant } from './helpers/world.ts';
import { grantConsent } from '../../src/platform/consent/grants.ts';

process.env.MV_KEK = randomBytes(32).toString('base64');
process.env.REDIS_URL = ''; // empty = unset; Prisma's .env loading only fills missing variables
const require = createRequire(import.meta.url);

// A stand-in clamd that finds every upload clean (the scanner itself is tested in file-store).
let clamd: Server;
const startClamd = (): Promise<number> => {
  clamd = createServer((socket) => {
    let buf = Buffer.alloc(0);
    socket.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      if (buf.length >= 4 && buf.subarray(-4).readUInt32BE(0) === 0) socket.end('stream: OK\0');
    });
  });
  return new Promise((resolve) =>
    clamd.listen(0, '127.0.0.1', () => resolve((clamd.address() as { port: number }).port)),
  );
};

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
const dx = { rank: 'PRIMARY', certainty: 'CONFIRMED', icd10Code: 'K02.1', display: 'Fixture concept' };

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
  return { id: res.body.data.id as string, appointmentId: appt.id };
}
async function save(id: string, values: Record<string, unknown>) {
  const cur = (await as(doctor(), 'get', `/api/v1/encounters/${id}`)).body.data;
  const res = await as(doctor(), 'put', `/api/v1/encounters/${id}/draft`).send({
    version: cur.version,
    values: { ...cur.values, ...values },
  });
  expect(res.status, JSON.stringify(res.body.error)).toBe(200);
  return res.body.data;
}
async function reviews(id: string) {
  expect(
    (await as(doctor(), 'post', `/api/v1/encounters/${id}/allergy-review`).send({ outcome: 'NO_KNOWN_ALLERGIES' }))
      .status,
  ).toBe(200);
  expect((await as(doctor(), 'post', `/api/v1/encounters/${id}/medication-review`).send({})).status).toBe(200);
}
const sign = async (id: string) => {
  const version = (await as(doctor(), 'get', `/api/v1/encounters/${id}`)).body.data.version;
  return as(doctor(), 'post', `/api/v1/encounters/${id}/sign`).send({ version });
};
const odontogram = (id: string) => as(doctor(), 'get', `/api/v1/dental/encounters/${id}/odontogram`);
const procedures = (id: string) => as(doctor(), 'get', `/api/v1/dental/encounters/${id}/procedures`);

const BASE = {
  'core.complaint': 'Pain in the upper right back tooth with cold drinks',
  'dental.complaintTeeth': [{ tooth: '16' }],
  'dental.habitsScreen': 'NONE',
  'core.diagnoses': [dx],
};
const CHART_V1 = {
  dentition: 'PERMANENT',
  teeth: [
    {
      tooth: 16,
      items: [
        { surface: 'O_I', code: 'CARIES', state: 'EXISTING', icdas: 5, depth: 'INNER_DENTINE' },
        { surface: 'O_I', code: 'RESTORATION', state: 'COMPLETED', material: 'COMPOSITE' },
      ],
    },
    { tooth: 36, items: [{ code: 'CROWN', state: 'PLANNED', material: 'ZIRCONIA' }] },
  ],
};
const RESTORATION = (over: Record<string, unknown> = {}) => ({
  type: 'RESTORATION',
  teeth: [16],
  surfaces: ['O_I'],
  consentReference: 'CF-2026-0101',
  detail: { material: 'COMPOSITE', cavityClass: 'I' },
  la: {
    agentId: 'lidocaine_2_adrenaline',
    adrenalineRatio: '1:100,000',
    cartridges: 11,
    cartridgeVolumeMl: 2.2,
    technique: 'INFILTRATION',
  },
  ...over,
});

let first = { id: '', appointmentId: '' };
let second = { id: '', appointmentId: '' };
let v1Id = '';

beforeAll(async () => {
  process.env.CLAMAV_HOST = '127.0.0.1';
  process.env.CLAMAV_PORT = String(await startClamd());
  process.env.CLAMAV_TIMEOUT_MS = '3000';
  db = await startTestDb();
  process.env.DATABASE_URL = db.urlFor('mv_app');
  A = await buildTenant(db.su, 'A');
  B = await buildTenant(db.su, 'B');
  await db.su.doctor.update({
    where: { id: A.ids.doctor as string },
    data: { specialization: 'Dentistry', professionType: 'DENTAL_SURGEON' },
  });
  await db.su.patient.update({ where: { id: patientId() }, data: { dob: new Date('1980-02-11'), gender: 'male' } });
  await db.su.patientAllergy.updateMany({
    where: { patientId: patientId() },
    data: { active: false, inactivatedBy: 'fixture', inactivatedAt: new Date(), inactivatedReason: 'fixture reset' },
  });
  await db.su.terminologyConcept.create({
    data: { system: 'ICD10', code: 'K02.1', version: 'fixture', display: 'Fixture concept' },
  });
  await grantConsent(db.su, {
    patientId: patientId(),
    granteeUserId: A.users.doctor.userId,
    actorUserId: A.ids.patientUser as string,
  });
  app = require('../../src/app.js');
  first = await newEncounter('2026-09-01T04:00:00Z');
}, 300_000);

afterAll(async () => {
  await db?.stop();
  clamd?.close();
});

describe('dental history', () => {
  test('a dentist’s encounter opens in DENTISTRY; complaint keyed to teeth; habits always asked', async () => {
    const e = (await as(doctor(), 'get', `/api/v1/encounters/${first.id}`)).body.data;
    expect(e).toMatchObject({ workspace: 'DENTISTRY', form: { id: 'dental.encounter', version: 1 } });
    expect(e.obligations.missing).toEqual(
      expect.arrayContaining(['core.complaint', 'dental.complaintTeeth', 'dental.habitsScreen', 'core.diagnoses']),
    );
  });

  test('positive habits make the oral cancer / OSMF screen mandatory', async () => {
    const e = await save(first.id, { 'dental.habitsScreen': 'PRESENT' });
    expect(e.obligations.missing).toEqual(
      expect.arrayContaining([
        'dental.habits',
        'dental.mucosaExam',
        'dental.blanching',
        'dental.fibrousBands',
        'dental.mouthOpeningMm',
        'dental.tongueProtrusionMm',
      ]),
    );
    const none = await save(first.id, { 'dental.habitsScreen': 'NONE' });
    expect(none.obligations.missing).not.toContain('dental.mucosaExam');
  });

  test('swelling with trismus escalates: the action taken is required before signing', async () => {
    const e = await save(first.id, { ...BASE, 'dental.swelling': 'YES', 'dental.trismus': 'YES' });
    expect(e.obligations.missing).toContain('dental.escalation');
    await reviews(first.id);
    const refused = await sign(first.id);
    expect(refused.body.error).toMatchObject({
      code: 'OBLIGATIONS_MISSING',
      details: { fields: ['dental.escalation'] },
    });
    await save(first.id, { 'dental.trismus': 'NO' });
  });
});

describe('odontogram', () => {
  test('validated by clinical-core; a first version; optimistic edits', async () => {
    const empty = (await odontogram(first.id)).body.data;
    expect(empty).toMatchObject({ draft: null, previous: null, suggested: null, diff: [] });
    const bad = await as(doctor(), 'put', `/api/v1/dental/encounters/${first.id}/odontogram`).send({
      content: {
        dentition: 'PERMANENT',
        teeth: [{ tooth: 16, items: [{ surface: 'O_I', code: 'CARIES', state: 'EXISTING' }] }],
      },
    });
    expect(bad.body.error).toMatchObject({
      code: 'ODONTOGRAM_INVALID',
      message: 'Tooth 16: Caries needs its ICDAS code (1–6)',
    });
    const ok = await as(doctor(), 'put', `/api/v1/dental/encounters/${first.id}/odontogram`).send({
      content: CHART_V1,
    });
    expect(ok.status).toBe(200);
    expect(ok.body.data.draft).toMatchObject({ versionNo: 1, signed: false, version: 1 });
    expect(ok.body.data.diff).toHaveLength(3);
    v1Id = ok.body.data.draft.id;
    const stale = await as(doctor(), 'put', `/api/v1/dental/encounters/${first.id}/odontogram`).send({
      content: CHART_V1,
    });
    expect(stale.body.error.code).toBe('VERSION_CONFLICT');
    const again = await as(doctor(), 'put', `/api/v1/dental/encounters/${first.id}/odontogram`).send({
      version: 1,
      content: {
        ...CHART_V1,
        teeth: [...CHART_V1.teeth, { tooth: 48, mobility: 1, items: [{ code: 'EXTRACTION', state: 'PLANNED' }] }],
      },
    });
    expect(again.body.data.draft).toMatchObject({ versionNo: 1, version: 2 });
  });
});

describe('local anaesthetic and procedures', () => {
  test('LA needs a current weight; the visit total is checked; above the maximum nothing is saved', async () => {
    const noWeight = await as(doctor(), 'post', `/api/v1/dental/encounters/${first.id}/procedures`).send(RESTORATION());
    expect(noWeight.body.error.code).toBe('WEIGHT_REQUIRED');
    await save(first.id, { 'vitals.weight': 70 });
    const noConsent = await as(doctor(), 'post', `/api/v1/dental/encounters/${first.id}/procedures`).send(
      RESTORATION({ consentReference: '' }),
    );
    expect(noConsent.body.error).toMatchObject({ code: 'PROCEDURE_INVALID', message: 'Record the consent reference' });
    // 11 × 2.2 mL of lidocaine 2 % = 484 mg of min(7 × 70, 500) = 490 mg → warning.
    const saved = await as(doctor(), 'post', `/api/v1/dental/encounters/${first.id}/procedures`).send(RESTORATION());
    expect(saved.status, JSON.stringify(saved.body.error)).toBe(201);
    expect(saved.body.data.la).toMatchObject({
      status: 'warning',
      combinedPercent: 98.8,
      agents: [{ totalMg: 484, maxMg: 490 }],
    });
    expect(saved.body.data.procedures[0]).toMatchObject({
      laTotalMg: 484,
      operator: expect.any(String),
      text: 'Restoration 16 (O_I)',
    });
    // One more cartridge of any agent goes above the maximum: refused, no override, nothing saved.
    const over = await as(doctor(), 'post', `/api/v1/dental/encounters/${first.id}/procedures`).send(
      RESTORATION({
        la: { agentId: 'articaine_4_adrenaline', cartridges: 1, cartridgeVolumeMl: 1.7, technique: 'INFILTRATION' },
      }),
    );
    expect(over.body.error.code).toBe('LA_MAX_DOSE_EXCEEDED');
    expect(over.body.error.message).toMatch(/cannot be overridden/);
    expect((await procedures(first.id)).body.data.procedures).toHaveLength(1);
    const e = (await as(doctor(), 'get', `/api/v1/encounters/${first.id}`)).body.data;
    expect(e.obligations.missing).not.toContain('vitals.weight');
  });

  test('a lower weight recorded later makes the visit exceed the limit: signing is refused', async () => {
    await save(first.id, { 'vitals.weight': 60 });
    const view = (await procedures(first.id)).body.data;
    expect(view.la).toMatchObject({ status: 'hard_stop' });
    await reviews(first.id);
    const refused = await sign(first.id);
    expect(refused.body.error.code).toBe('LA_MAX_DOSE_EXCEEDED');
    await save(first.id, { 'vitals.weight': 70 });
  });

  test('procedures are voided with a reason, never deleted', async () => {
    const extra = await as(doctor(), 'post', `/api/v1/dental/encounters/${first.id}/procedures`).send({
      type: 'EXTRACTION',
      teeth: [48],
      consentReference: 'CF-2026-0102',
      detail: { technique: 'SURGICAL', sutures: true },
    });
    expect(extra.status).toBe(201);
    const p = extra.body.data.procedures.find((x: { type: string }) => x.type === 'EXTRACTION');
    const voided = await as(doctor(), 'post', `/api/v1/dental/encounters/${first.id}/procedures/${p.id}/void`).send({
      version: p.version,
      reason: 'Recorded on the wrong visit',
    });
    expect(voided.body.data.procedures.find((x: { id: string }) => x.id === p.id)).toMatchObject({
      voidReason: 'Recorded on the wrong visit',
      voidedAt: expect.any(String),
    });
    await expect(db.su.dentalProcedure.delete({ where: { id: p.id } })).rejects.toThrow(/never deleted/);
  });
});

describe('periodontal chart', () => {
  test('summary (CAL, BOP %, sextants) and stage / grade suggestions from the visit', async () => {
    await save(first.id, { 'dental.boneLossPercent': 40, 'dental.teethLostPerio': 1 });
    const res = await as(doctor(), 'put', `/api/v1/dental/encounters/${first.id}/perio`).send({
      chart: {
        teeth: [
          {
            tooth: 16,
            sites: {
              MB: { pd: 6, rec: 2, bop: true, plaque: true },
              B: { pd: 3, rec: 0 },
              DB: { pd: 5, rec: 1, bop: true },
              ML: { pd: 4, rec: 0 },
              L: { pd: 2, rec: 0 },
              DL: { pd: 3, rec: 1 },
            },
            furcation: { B: 2 },
          },
        ],
      },
    });
    expect(res.status, JSON.stringify(res.body.error)).toBe(200);
    expect(res.body.data.summary).toMatchObject({ bopPct: 33.3, worstInterdentalCalMm: 8, sitesPd4Plus: 3 });
    // CAL 8 mm, bone loss 40 % → stage III; 40 % at 46 years = 0.87 → grade B.
    expect(res.body.data.suggestion.stage).toMatchObject({ value: 'III', calc: 'calc:perio_stage_suggestion@1' });
    expect(res.body.data.suggestion.grade).toMatchObject({ value: 'B' });
    const bad = await as(doctor(), 'put', `/api/v1/dental/encounters/${first.id}/perio`).send({
      version: 1,
      chart: { teeth: [{ tooth: 11, sites: { B: { pd: 3 } }, furcation: { B: 1 } }] },
    });
    expect(bad.body.error).toMatchObject({ code: 'PERIO_INVALID', message: 'Tooth 11 has no B furcation entrance' });
  });
});

describe('signing and the next version', () => {
  test('signing freezes the odontogram, chart and procedures', async () => {
    await reviews(first.id);
    const signed = await sign(first.id);
    expect(signed.status, JSON.stringify(signed.body.error)).toBe(200);
    await expect(
      db.su.dentalOdontogramVersion.update({ where: { id: v1Id }, data: { content: CHART_V1 } }),
    ).rejects.toThrow(/signed encounter/);
    await expect(db.su.dentalOdontogramVersion.delete({ where: { id: v1Id } })).rejects.toThrow(/never deleted/);
    await expect(
      db.su.dentalProcedure.updateMany({ where: { encounterId: first.id }, data: { notes: 'x' } }),
    ).rejects.toThrow(/signed encounter/);
    const late = await as(doctor(), 'put', `/api/v1/dental/encounters/${first.id}/odontogram`).send({
      version: 2,
      content: CHART_V1,
    });
    expect(late.body.error.code).toBe('ENCOUNTER_SIGNED');
  });

  test('version N+1 starts from N carried forward and never changes N; versions are compared', async () => {
    const before = await db.su.dentalOdontogramVersion.findUniqueOrThrow({ where: { id: v1Id } });
    second = await newEncounter('2026-10-06T04:00:00Z');
    const start = (await odontogram(second.id)).body.data;
    expect(start.previous).toMatchObject({ versionNo: 1, signed: true });
    // This visit's completed restoration is carried as existing; the planned crown stays planned.
    expect(start.suggested.teeth[0].items[1]).toEqual({
      surface: 'O_I',
      code: 'RESTORATION',
      state: 'EXISTING',
      material: 'COMPOSITE',
      condition: 'SATISFACTORY',
    });
    const next = structuredClone(start.suggested);
    next.teeth[1].items[0].state = 'COMPLETED';
    const saved = await as(doctor(), 'put', `/api/v1/dental/encounters/${second.id}/odontogram`).send({
      content: next,
    });
    expect(saved.body.data.draft).toMatchObject({ versionNo: 2 });
    const v2 = await db.su.dentalOdontogramVersion.findUniqueOrThrow({ where: { encounterId: second.id } });
    expect(v2.previousVersionId).toBe(v1Id);
    const after = await db.su.dentalOdontogramVersion.findUniqueOrThrow({ where: { id: v1Id } });
    expect(after.content).toEqual(before.content);
    expect(after.version).toBe(before.version);
    // The restoration completed at visit 1 is now an existing one; the crown was completed today.
    expect(
      saved.body.data.diff.map((c: { tooth: number; code: string; kind: string }) => [c.tooth, c.code, c.kind]),
    ).toEqual([
      [16, 'RESTORATION', 'added'],
      [16, 'RESTORATION', 'removed'],
      [36, 'CROWN', 'changed'],
    ]);
    // Before signing, another clinician sees only signed versions.
    const list = (await as(doctor(), 'get', `/api/v1/dental/patients/${patientId()}/odontogram?from=1&to=2`)).body.data;
    expect(list.versions.map((v: { versionNo: number }) => v.versionNo)).toEqual([2, 1]);
    expect(list.compare).toMatchObject({ from: 1, to: 2 });
  });
});

describe('Dental Rx, radiographs, summary and the patient', () => {
  let rxId = '';
  test('Dental Rx: template from the workspace, teeth / procedures / instructions snapshotted, PDF rendered', async () => {
    await save(second.id, {
      ...BASE,
      'vitals.weight': 70,
      'dental.postOp': 'Do not eat for one hour; avoid chewing on the right side today',
      'dental.oralHygiene': 'Brush twice daily with a soft brush; floss at night',
      'core.followUp': { dueDate: '2026-11-04', purpose: 'Crown review' },
    });
    await as(doctor(), 'post', `/api/v1/dental/encounters/${second.id}/procedures`).send({
      type: 'CROWN',
      teeth: [36],
      consentReference: 'CF-2026-0201',
      detail: { stage: 'CEMENTATION', material: 'ZIRCONIA' },
    });
    const draft = await as(doctor(), 'post', '/api/v1/prescriptions/drafts').send({
      encounterId: second.id,
      items: [
        {
          drugText: 'Synthetic analgesic',
          strength: '400 mg',
          dose: 400,
          doseUnit: 'mg',
          timesPerDay: 3,
          durationDays: 3,
        },
      ],
    });
    expect(draft.status, JSON.stringify(draft.body.error)).toBe(201);
    expect(draft.body.data.prescription.template).toBe('DENTAL');
    rxId = draft.body.data.prescription.id;
    const check = (await as(doctor(), 'get', `/api/v1/prescriptions/${rxId}/check`)).body.data.findings;
    const overrides = Object.fromEntries(
      check
        .filter((f: { severity: string }) => f.severity === 'hard_stop' || f.severity === 'major')
        .map((f: { id: string }) => [f.id, 'Reviewed with the patient and documented in the notes']),
    );
    const issued = await as(doctor(), 'post', `/api/v1/prescriptions/${rxId}/issue`).send({
      version: draft.body.data.prescription.version,
      overrides,
    });
    expect(issued.status, JSON.stringify(issued.body.error)).toBe(200);
    expect(issued.body.data.templateData).toMatchObject({
      teeth: [16, 36],
      procedures: ['Crown 36'],
      postOp: 'Do not eat for one hour; avoid chewing on the right side today',
      reviewDate: '2026-11-04',
    });
    const { drainOutbox } = await import('../../src/platform/outbox/drain.ts');
    const worker = (require('../../src/config/prisma.js') as { $unscoped: PrismaClient }).$unscoped;
    await db.su.outboxEvent.updateMany({
      where: { topic: { not: 'document.render' }, processedAt: null },
      data: { processedAt: new Date() },
    });
    await drainOutbox(worker);
    const doc = await db.su.clinicalDocument.findFirst({
      where: { generatedKind: 'GENERAL_RX', sourceId: rxId },
      include: { file: true },
    });
    expect(doc?.file.mimeType).toBe('application/pdf');
  });

  test('radiographs name their tooth', async () => {
    const buf = await sharp({ create: { width: 600, height: 400, channels: 3, background: '#808080' } })
      .jpeg()
      .toBuffer();
    const up = (tooth: string) =>
      as(doctor(), 'post', `/api/v1/clinical-images/appointments/${second.appointmentId}`)
        .field('region', 'Upper right molar region')
        .field('laterality', 'RIGHT')
        .field('imageType', 'RADIOGRAPH')
        .field('toothFdi', tooth)
        .field('encounterId', second.id)
        .attach('file', buf, 'iopa.jpg');
    const ok = await up('16');
    expect(ok.status, JSON.stringify(ok.body.error)).toBe(201);
    expect(ok.body.data).toMatchObject({ toothFdi: 16, imageType: 'RADIOGRAPH' });
    expect((await up('19')).status).toBe(400);
    const list = (await as(doctor(), 'get', `/api/v1/clinical-images/patient/${patientId()}?toothFdi=16`)).body.data;
    expect(list.map((i: { id: string }) => i.id)).toEqual([ok.body.data.id]);
  });

  test('summary and the patient’s plan', async () => {
    await reviews(second.id);
    const signed = await sign(second.id);
    expect(signed.status, JSON.stringify(signed.body.error)).toBe(200);
    const s = (await as(doctor(), 'get', `/api/v1/dental/patients/${patientId()}/summary`)).body.data;
    expect(s).toMatchObject({ visits: 2, odontogram: { versionNo: 2 }, nextFollowUp: { dueDate: '2026-11-04' } });
    expect(s.plan.map((p: { tooth: number; code: string }) => [p.tooth, p.code])).toEqual([[48, 'EXTRACTION']]);
    expect(s.perio).toHaveLength(1);
    expect(s.procedures.map((p: { text: string }) => p.text)).toEqual(['Crown 36', 'Restoration 16 (O_I)']);

    const me = (await as(A.users.patient, 'get', '/api/v1/dental/me')).body.data;
    expect(me.plan).toEqual([{ tooth: 48, text: 'Extraction (planned)', code: 'EXTRACTION', surface: null }]);
    expect(me.prescription).toMatchObject({
      id: rxId,
      oralHygiene: 'Brush twice daily with a soft brush; floss at night',
    });
    expect(me.chart.teeth.find((t: { tooth: number }) => t.tooth === 36)).toMatchObject({ completed: 1 });

    const other = await sessionFor(db.su, A.ids.otherDoctorUser as string, 'doctor', A.hospitalId);
    expect((await as(other, 'get', `/api/v1/dental/patients/${patientId()}/summary`)).body.error.code).toBe(
      'CONSENT_REQUIRED',
    );
    expect((await as(B.users.doctor, 'get', `/api/v1/dental/encounters/${second.id}/odontogram`)).status).toBe(404);
  });
});
