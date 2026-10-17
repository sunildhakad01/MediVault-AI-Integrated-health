// Phase 10d: the Dermatology workspace through the API on mv_app (brief §7.2 acceptance):
// laterality invariant on lesions and application sites; tri-state bedside signs never collapse;
// scores offered by diagnosis context and computed on the server; a lesion keeps its id across
// visits with its history, frozen once signed and never deleted; photo comparison of two dated
// images of the same lesion, genital photographs only with explicit media consent; the
// Dermatology Rx (topical sites, isotretinoin requirements, snapshot of advice and follow-up,
// PDF); the clinician's summary and the patient's view (application map, consented photos,
// UAS7 from the diary).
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
const dx = (code: string, rank = 'PRIMARY') => ({
  rank,
  certainty: 'CONFIRMED',
  icd10Code: code,
  display: 'Fixture concept',
});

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
const lesions = (id: string) => as(doctor(), 'get', `/api/v1/derm/encounters/${id}/lesions`);
const photo = (color: string) =>
  sharp({ create: { width: 800, height: 600, channels: 3, background: color } })
    .jpeg()
    .toBuffer();

const FOREARM = { view: 'anterior', region: 'forearm', side: 'LEFT', x: 0.21, y: 0.44, morphology: 'PLAQUE' };
const BASE = {
  'core.complaint': 'Itchy scaly patches for two months',
  'core.complaint.durationDays': 60,
  'derm.complaintSite': [
    { id: 'c1', kind: 'pin', view: 'anterior', region: 'forearm', side: 'LEFT', finding: 'RASH', x: 0.2, y: 0.4 },
  ],
};
const PASI_GRID = [
  { area: 'HEAD', erythema: 2, induration: 1, desquamation: 1, areaPct: 20 },
  { area: 'UPPER_LIMBS', erythema: 2, induration: 2, desquamation: 1, areaPct: 5 },
  { area: 'TRUNK', erythema: 3, induration: 2, desquamation: 2, areaPct: 35 },
  { area: 'LOWER_LIMBS', erythema: 1, induration: 1, desquamation: 1, areaPct: 0 },
];

let first = { id: '', appointmentId: '' };
let second = { id: '', appointmentId: '' };
let lesionId = '';
let lesionLabel = '';
const lesionPhotos: string[] = [];
let genitalPhoto = '';

beforeAll(async () => {
  process.env.CLAMAV_HOST = '127.0.0.1';
  process.env.CLAMAV_PORT = String(await startClamd());
  process.env.CLAMAV_TIMEOUT_MS = '3000';
  db = await startTestDb();
  process.env.DATABASE_URL = db.urlFor('mv_app');
  A = await buildTenant(db.su, 'A');
  B = await buildTenant(db.su, 'B');
  // The other clinicians work in the same workspace, so the isolation checks below reach the
  // tenant / author rules rather than stopping at WORKSPACE_MISMATCH (Phase 10f).
  await db.su.doctor.updateMany({
    where: { id: { in: [A.ids.doctor as string, A.ids.otherDoctor as string, B.ids.doctor as string] } },
    data: { specialization: 'Dermatology' },
  });
  await db.su.patient.update({ where: { id: patientId() }, data: { dob: new Date('2002-03-14'), gender: 'female' } });
  await db.su.patientAllergy.updateMany({
    where: { patientId: patientId() },
    data: { active: false, inactivatedBy: 'fixture', inactivatedAt: new Date(), inactivatedReason: 'fixture reset' },
  });
  for (const code of ['L40.0', 'L50.0'])
    await db.su.terminologyConcept.create({
      data: { system: 'ICD10', code, version: 'fixture', display: 'Fixture concept' },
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

describe('dermatology encounter', () => {
  test('a dermatologist’s encounter opens in DERMATOLOGY; the site is pinned on the body map', async () => {
    const e = (await as(doctor(), 'get', `/api/v1/encounters/${first.id}`)).body.data;
    expect(e).toMatchObject({ workspace: 'DERMATOLOGY', type: 'NEW', form: { id: 'derm.encounter', version: 1 } });
    expect(e.obligations.missing).toEqual(
      expect.arrayContaining(['core.complaint', 'core.complaint.durationDays', 'derm.complaintSite', 'core.diagnoses']),
    );
    // Laterality invariant on the map: a paired region without a side is a problem (and blocks signing).
    const res = await as(doctor(), 'put', `/api/v1/encounters/${first.id}/draft`).send({
      version: e.version,
      values: { 'derm.complaintSite': [{ ...BASE['derm.complaintSite'][0], side: undefined }] },
    });
    expect(res.status).toBe(200);
    expect(res.body.data.problems['derm.complaintSite']).toBe('finding 1: Forearm needs a side (left, right or both)');
  });

  test('scores are offered by diagnosis context and computed on the server', async () => {
    let e = await save(first.id, { ...BASE, 'derm.pasiGrid': PASI_GRID });
    expect(e.obligations.hidden).toEqual(expect.arrayContaining(['derm.pasi', 'derm.easi', 'derm.salt']));
    e = await save(first.id, { 'core.diagnoses': [dx('L40.0')] });
    expect(e.obligations.hidden).not.toContain('derm.pasi');
    expect(e.obligations.hidden).toContain('derm.easi');
    expect(e.obligations.missing).toContain('derm.jointSymptoms');
    expect(e.computed['derm.pasi']).toMatchObject({ value: 8.1, calcId: 'pasi', calcVersion: 1 });
  });

  test('bedside signs and tri-states keep "not tested" / "unknown" through signing', async () => {
    const bad = await save(first.id, { 'derm.bedsideSigns': [{ sign: 'DARIER' }] });
    expect(bad.problems['derm.bedsideSigns']).toBe('row 1: result is required');
    await save(first.id, {
      'derm.bedsideSigns': [
        { sign: 'AUSPITZ', result: 'POSITIVE' },
        { sign: 'NIKOLSKY', result: 'NOT_TESTED' },
      ],
      'derm.recurrence': 'UNKNOWN',
      'derm.jointSymptoms': 'NO',
    });
    const e = (await as(doctor(), 'get', `/api/v1/encounters/${first.id}`)).body.data;
    expect(e.problems).toEqual({});
  });
});

describe('lesions', () => {
  test('laterality invariant: paired regions need a side, unpaired ones refuse it', async () => {
    const noSide = await as(doctor(), 'post', `/api/v1/derm/encounters/${first.id}/lesions`).send({
      ...FOREARM,
      side: undefined,
    });
    expect(noSide.status).toBe(422);
    expect(noSide.body.error).toMatchObject({
      code: 'LESION_INVALID',
      message: 'Forearm needs a side (left, right or both)',
    });
    const sided = await as(doctor(), 'post', `/api/v1/derm/encounters/${first.id}/lesions`).send({
      ...FOREARM,
      view: 'anterior',
      region: 'chest',
    });
    expect(sided.body.error).toMatchObject({ code: 'LESION_INVALID', message: 'Chest has no side' });
  });

  test('a new lesion gets the next label and its first observation', async () => {
    const before = (await lesions(first.id)).body.data.lesions.length;
    const res = await as(doctor(), 'post', `/api/v1/derm/encounters/${first.id}/lesions`).send({
      ...FOREARM,
      secondary: ['SCALE'],
      lengthMm: 24,
      widthMm: 18,
      colour: 'ERYTHEMATOUS',
      border: 'WELL_DEFINED',
      induration: true,
    });
    expect(res.status).toBe(201);
    const list = res.body.data.lesions;
    expect(list).toHaveLength(before + 1);
    const l = list.at(-1);
    expect(l).toMatchObject({
      label: `L${before + 1}`,
      region: 'forearm',
      side: 'LEFT',
      site: 'Forearm (left)',
      status: 'ACTIVE',
      current: { morphology: 'PLAQUE', lengthMm: 24, secondary: ['SCALE'], editable: true },
    });
    expect(l.history).toHaveLength(1);
    lesionId = l.id;
    lesionLabel = l.label;
  });

  test('signing freezes the visit’s observations; lesions are never deleted', async () => {
    await reviews(first.id);
    const signed = await sign(first.id);
    expect(signed.status, JSON.stringify(signed.body.error)).toBe(200);
    const late = await as(doctor(), 'put', `/api/v1/derm/encounters/${first.id}/lesions/${lesionId}`).send({
      ...FOREARM,
      version: 1,
    });
    expect(late.body.error.code).toBe('ENCOUNTER_SIGNED');
    await expect(
      db.su.dermLesionObservation.updateMany({ where: { lesionId }, data: { notes: 'tamper' } }),
    ).rejects.toThrow(/signed encounter/);
    await expect(db.su.dermLesion.delete({ where: { id: lesionId } })).rejects.toThrow(/never deleted/);
    await expect(db.su.dermLesionObservation.deleteMany({ where: { lesionId } })).rejects.toThrow(/never deleted/);
    await expect(db.su.dermLesion.update({ where: { id: lesionId }, data: { label: 'L99' } })).rejects.toThrow(
      /keeps its identity/,
    );
    // What was recorded is what the signed record says: "not tested" and "unknown" stay so.
    const rec = (await as(doctor(), 'get', `/api/v1/encounters/${first.id}`)).body.data;
    expect(rec.status).toBe('SIGNED');
    expect(rec.values['derm.bedsideSigns']).toEqual([
      { sign: 'AUSPITZ', result: 'POSITIVE' },
      { sign: 'NIKOLSKY', result: 'NOT_TESTED' },
    ]);
    expect(rec.values['derm.recurrence']).toBe('UNKNOWN');
  });

  test('the lesion persists into the next visit with its history', async () => {
    second = await newEncounter('2026-10-06T04:00:00Z');
    const e = (await as(doctor(), 'get', `/api/v1/encounters/${second.id}`)).body.data;
    expect(e.type).toBe('FOLLOW_UP');
    const carried = (await lesions(second.id)).body.data.lesions.find((l: { id: string }) => l.id === lesionId);
    expect(carried).toMatchObject({
      label: lesionLabel,
      current: null,
      history: [{ encounterId: first.id, editable: false }],
    });
    const seen = await as(doctor(), 'put', `/api/v1/derm/encounters/${second.id}/lesions/${lesionId}`).send({
      ...FOREARM,
      lengthMm: 12,
      widthMm: 10,
    });
    expect(seen.status).toBe(200);
    const now = seen.body.data.lesions.find((l: { id: string }) => l.id === lesionId);
    expect(now.history.map((h: { encounterId: string; lengthMm: number }) => [h.encounterId, h.lengthMm])).toEqual([
      [first.id, 24],
      [second.id, 12],
    ]);
    // Correcting this visit's observation needs its version.
    const stale = await as(doctor(), 'put', `/api/v1/derm/encounters/${second.id}/lesions/${lesionId}`).send({
      ...FOREARM,
      lengthMm: 11,
    });
    expect(stale.body.error.code).toBe('VERSION_CONFLICT');
    const fixed = await as(doctor(), 'put', `/api/v1/derm/encounters/${second.id}/lesions/${lesionId}`).send({
      ...FOREARM,
      lengthMm: 11,
      version: now.current.version,
    });
    expect(fixed.body.data.lesions.find((l: { id: string }) => l.id === lesionId).current.lengthMm).toBe(11);
  });

  test('another clinician and another hospital cannot reach the lesions', async () => {
    const other = await sessionFor(db.su, A.ids.otherDoctorUser as string, 'doctor', A.hospitalId);
    expect((await as(other, 'get', `/api/v1/derm/encounters/${second.id}/lesions`)).status).toBe(404);
    expect((await as(other, 'get', `/api/v1/derm/patients/${patientId()}/summary`)).body.error.code).toBe(
      'CONSENT_REQUIRED',
    );
    const res = await as(B.users.doctor, 'put', `/api/v1/derm/encounters/${second.id}/lesions/${lesionId}`).send(
      FOREARM,
    );
    expect(res.status).toBe(404);
  });
});

describe('photographs', () => {
  const upload = (appointmentId: string, fields: Record<string, string>, color = '#c08060') => {
    let r = as(doctor(), 'post', `/api/v1/clinical-images/appointments/${appointmentId}`);
    for (const [k, v] of Object.entries(fields)) r = r.field(k, v);
    return photo(color).then((buf) => r.attach('file', buf, 'IMG.jpg'));
  };

  test('photographs name their lesion and encounter; the comparison shows two dated images of that lesion', async () => {
    const a = await upload(first.appointmentId, {
      region: 'forearm',
      laterality: 'LEFT',
      imageType: 'CLOSE_UP',
      lesionId,
      encounterId: first.id,
      capturedAt: '2026-09-01T05:00:00Z',
    });
    expect(a.status, JSON.stringify(a.body.error)).toBe(201);
    expect(a.body.data).toMatchObject({ lesionId, encounterId: first.id, mediaConsentAt: null });
    const b = await upload(
      second.appointmentId,
      { region: 'forearm', laterality: 'LEFT', imageType: 'CLOSE_UP', lesionId, encounterId: second.id },
      '#a06050',
    );
    expect(b.status).toBe(201);
    // Another patient's lesion, or an encounter of another appointment, is refused.
    const foreign = await upload(second.appointmentId, {
      region: 'forearm',
      laterality: 'LEFT',
      imageType: 'CLOSE_UP',
      lesionId: B.ids.derm_lesion as string,
    });
    expect(foreign.status).toBe(404);
    const wrongEnc = await upload(second.appointmentId, {
      region: 'forearm',
      laterality: 'LEFT',
      imageType: 'CLOSE_UP',
      encounterId: first.id,
    });
    expect(wrongEnc.status).toBe(404);

    const cmp = await as(doctor(), 'get', `/api/v1/derm/patients/${patientId()}/lesions/${lesionId}/photos`);
    expect(cmp.status).toBe(200);
    expect(cmp.body.data.lesion).toMatchObject({ id: lesionId, label: lesionLabel, site: 'Forearm (left)' });
    const { before, after } = cmp.body.data.compare;
    expect([before.id, after.id]).toEqual([a.body.data.id, b.body.data.id]);
    expect(before.capturedAt.slice(0, 10)).not.toBe(after.capturedAt.slice(0, 10));
    lesionPhotos.push(a.body.data.id, b.body.data.id);
  });

  test('genital photographs need explicit media consent, which is recorded', async () => {
    const fields = { region: 'genital', laterality: 'MIDLINE', imageType: 'REGIONAL', showToPatient: 'false' };
    const refused = await upload(second.appointmentId, fields);
    expect(refused.body.error.code).toBe('MEDIA_CONSENT_REQUIRED');
    const free = await upload(second.appointmentId, { ...fields, region: 'Genital region, left labium' });
    expect(free.body.error.code).toBe('MEDIA_CONSENT_REQUIRED');
    const ok = await upload(second.appointmentId, { ...fields, mediaConsent: 'true' });
    expect(ok.status).toBe(201);
    expect(ok.body.data.mediaConsentAt).toEqual(expect.any(String));
    genitalPhoto = ok.body.data.id;
  });
});

describe('Dermatology Rx', () => {
  let rxId = '';
  const ISO = {
    drugText: 'Isotretinoin',
    strength: '20 mg',
    form: 'capsule',
    route: 'oral',
    dose: 20,
    doseUnit: 'mg',
    timesPerDay: 1,
    durationDays: 30,
    category: 'SYSTEMIC',
    indication: 'Fixture indication',
  };
  const TOPICAL = {
    drugText: 'Synthetic topical',
    strength: '0.05%',
    form: 'ointment',
    timesPerDay: 2,
    durationDays: 14,
    category: 'TOPICAL',
    instructions: 'Thin layer',
    taper: 'Once daily in week two',
  };
  const findings = (r: request.Response) =>
    (r.body.data.check?.findings ?? r.body.data.findings).map((f: { rule: string }) => f.rule);

  test('application sites obey the laterality invariant; a topical needs its sites to issue', async () => {
    await save(second.id, {
      ...BASE,
      'core.diagnoses': [dx('L40.0'), dx('L50.0', 'SECONDARY')],
      'derm.jointSymptoms': 'UNKNOWN',
      'derm.advice.sunscreen': 'Broad-spectrum sunscreen every morning',
      'derm.advice.warningSigns': 'Return if blisters appear',
      'core.followUp': { dueDate: '2026-11-04', purpose: 'Review response' },
      'derm.followUpScores': ['PASI'],
      'derm.followUpPhotos': true,
    });
    const bad = await as(doctor(), 'post', '/api/v1/prescriptions/drafts').send({
      encounterId: second.id,
      items: [{ ...TOPICAL, applicationSites: [{ region: 'palm' }] }],
    });
    expect(bad.status).toBe(400);
    expect(JSON.stringify(bad.body.error)).toContain('Palm needs a side');
    const draft = await as(doctor(), 'post', '/api/v1/prescriptions/drafts').send({
      encounterId: second.id,
      items: [TOPICAL],
    });
    expect(draft.status).toBe(201);
    expect(draft.body.data.prescription.template).toBe('DERMATOLOGY');
    rxId = draft.body.data.prescription.id;
    const issue = await as(doctor(), 'post', `/api/v1/prescriptions/${rxId}/issue`).send({
      version: draft.body.data.prescription.version,
    });
    expect(issue.body.error).toMatchObject({
      code: 'RX_INCOMPLETE',
      message: 'Medicine 1: pick where it is applied on the body map',
    });
  });

  test('isotretinoin is blocked until weight, pregnancy status and baseline tests are recorded', async () => {
    const put = async (items: object[]) => {
      const cur = (await as(doctor(), 'get', `/api/v1/prescriptions/${rxId}/check`)).status;
      expect(cur).toBe(200);
      const v = (await as(doctor(), 'get', `/api/v1/prescriptions/encounter/${second.id}`)).body.data[0].version;
      return as(doctor(), 'put', `/api/v1/prescriptions/${rxId}/draft`).send({ version: v, items });
    };
    const items = [
      { ...TOPICAL, applicationSites: [{ region: 'forearm', side: 'BILATERAL' }, { region: 'scalp' }] },
      ISO,
    ];
    let r = await put(items);
    expect(findings(r)).toContain('population.isotretinoin-requirements');
    expect(
      r.body.data.check.findings.find((f: { rule: string }) => f.rule === 'population.isotretinoin-requirements'),
    ).toMatchObject({ severity: 'blocked', positions: [2] });
    const v = (await as(doctor(), 'get', `/api/v1/prescriptions/encounter/${second.id}`)).body.data[0].version;
    expect(
      (await as(doctor(), 'post', `/api/v1/prescriptions/${rxId}/issue`).send({ version: v })).body.error.code,
    ).toBe('SAFETY_BLOCKED');
    await save(second.id, { 'derm.reproductivePotential': 'YES', 'derm.pregnancyStatus': 'PREGNANT' });
    r = await put(items);
    expect(findings(r)).toContain('population.isotretinoin-pregnancy');
    await save(second.id, {
      'vitals.weight': 60,
      'derm.pregnancyStatus': 'NOT_PREGNANT',
      'derm.isotretinoinLabsConfirmed': true,
      'derm.isotretinoinLabs': 'Fixture laboratory results reviewed',
    });
    r = await put(items);
    expect(findings(r).filter((x: string) => x.includes('isotretinoin'))).toEqual([]);
  });

  test('issued: items keep category, sites and taper; diagnoses, advice and follow-up are snapshotted; the PDF renders', async () => {
    const v = (await as(doctor(), 'get', `/api/v1/prescriptions/encounter/${second.id}`)).body.data[0].version;
    const check = (await as(doctor(), 'get', `/api/v1/prescriptions/${rxId}/check`)).body.data.findings;
    const overrides = Object.fromEntries(
      check
        .filter((f: { severity: string }) => f.severity === 'hard_stop' || f.severity === 'major')
        .map((f: { id: string }) => [f.id, 'Reviewed with the patient and documented in the notes']),
    );
    const issued = await as(doctor(), 'post', `/api/v1/prescriptions/${rxId}/issue`).send({ version: v, overrides });
    expect(issued.status, JSON.stringify(issued.body.error)).toBe(200);
    expect(issued.body.data).toMatchObject({
      status: 'ISSUED',
      template: 'DERMATOLOGY',
      items: [
        {
          category: 'TOPICAL',
          applicationSites: [{ region: 'forearm', side: 'BILATERAL' }, { region: 'scalp' }],
          taper: 'Once daily in week two',
        },
        { drugText: 'Isotretinoin', category: 'SYSTEMIC' },
      ],
      templateData: {
        diagnoses: [
          { rank: 'PRIMARY', icd10Code: 'L40.0' },
          { rank: 'SECONDARY', icd10Code: 'L50.0' },
        ],
        advice: { sunscreen: 'Broad-spectrum sunscreen every morning', warningSigns: 'Return if blisters appear' },
        followUp: { dueDate: '2026-11-04', scores: ['PASI'], photographs: true },
      },
    });
    // A later edit of the encounter does not change what was issued.
    await save(second.id, { 'derm.advice.sunscreen': 'Changed after issue' });
    const again = (await as(doctor(), 'get', `/api/v1/prescriptions/encounter/${second.id}`)).body.data[0];
    expect(again.templateData.advice.sunscreen).toBe('Broad-spectrum sunscreen every morning');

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
    expect(doc?.title).toBe(`Prescription ${rxId}`);
  });
});

describe('summary and the patient', () => {
  test('summary: lesions with history, PASI trend, cumulative isotretinoin, follow-up', async () => {
    await save(second.id, { 'derm.pasiGrid': PASI_GRID.map((r) => ({ ...r, erythema: 1 })) });
    await reviews(second.id);
    const signed = await sign(second.id);
    expect(signed.status, JSON.stringify(signed.body.error)).toBe(200);
    const s = (await as(doctor(), 'get', `/api/v1/derm/patients/${patientId()}/summary`)).body.data;
    expect(s.visits).toBe(2);
    expect(s.lesions.find((l: { id: string }) => l.id === lesionId).history).toHaveLength(2);
    expect(
      s.scores.find((x: { code: string }) => x.code === 'derm.pasi').points.map((p: { value: number }) => p.value),
    ).toEqual([8.1, 5.9]);
    // 20 mg × 1 × 30 days = 600 mg; ÷ 60 kg = 10 mg/kg.
    expect(s.isotretinoin).toMatchObject({ totalMg: 600, mgPerKg: 10, weightKg: 60 });
    expect(s.nextFollowUp).toBe('2026-11-04');
    expect(s.uas7).toMatchObject({ value: null, daysLogged: 0 });
  });

  test('the patient: treatment with the application map, consented photographs only, diary → UAS7', async () => {
    const me = (await as(A.users.patient, 'get', '/api/v1/derm/me')).body.data;
    expect(me.treatment.items[0]).toMatchObject({
      category: 'TOPICAL',
      sites: [
        { region: 'forearm', side: 'BILATERAL', label: 'Forearm (both)' },
        { region: 'scalp', side: null, label: 'Scalp' },
      ],
      taper: 'Once daily in week two',
    });
    expect(me.applicationMap).toEqual([
      { region: 'forearm', side: 'BILATERAL' },
      { region: 'scalp', side: null },
    ]);
    expect(me.treatment.advice).toEqual(
      expect.arrayContaining([{ heading: 'Sun protection', text: 'Broad-spectrum sunscreen every morning' }]),
    );
    // Photographs marked for the patient only (the genital one was not), with their lesion's label.
    const mine = me.photos.filter((p: { lesionId: string | null }) => p.lesionId === lesionId);
    expect(mine.map((p: { id: string; lesionLabel: string }) => [p.id, p.lesionLabel])).toEqual(
      lesionPhotos.map((id) => [id, lesionLabel]),
    );
    expect(me.photos.map((p: { id: string }) => p.id)).not.toContain(genitalPhoto);
    expect(me.scores[0].code).toBe('derm.pasi');

    const today = new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);
    const day = (k: number) => new Date(Date.parse(today) - k * 86_400_000).toISOString().slice(0, 10);
    let last: request.Response | undefined;
    for (let k = 6; k >= 0; k--)
      last = await as(A.users.patient, 'post', '/api/v1/derm/me/diary').send({ date: day(k), wheals: 2, itch: k % 2 });
    // Wheals 2 on each of 7 days (14) + itch 1 on three of them (3) = 17.
    expect(last?.body.data).toMatchObject({ value: 17, daysLogged: 7, to: today });
    expect(
      (await as(A.users.patient, 'post', '/api/v1/derm/me/diary').send({ date: day(8), wheals: 1, itch: 1 })).status,
    ).toBe(400);
    expect((await as(A.users.patient, 'post', '/api/v1/derm/me/diary').send({ wheals: 4, itch: 1 })).status).toBe(400);
    const s = (await as(doctor(), 'get', `/api/v1/derm/patients/${patientId()}/summary`)).body.data;
    expect(s.uas7).toMatchObject({ value: 17, daysLogged: 7 });
    // A patient without dermatology care cannot keep the diary.
    expect(
      (await as(B.users.patient, 'post', '/api/v1/derm/me/diary').send({ wheals: 1, itch: 1 })).body.error.code,
    ).toBe('NO_DERMATOLOGY_CARE');
  });
});
