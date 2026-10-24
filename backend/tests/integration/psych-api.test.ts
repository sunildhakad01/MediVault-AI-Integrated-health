// Phase 10c: the Psychology workspace through the API on mv_app (brief §7.4 acceptance):
// licensed instruments are not renderable (external results only); scoring on the server;
// PHQ-9 item 9 escalates — the session cannot be signed without the risk assessment, a
// disposition and a safety plan created or reviewed in it; process notes are encrypted and
// isolated (other clinician, administrators, the patient, the worker, AI, timeline, record all
// denied or absent; supervision only when the author grants it); treatment plans versioned with
// a PDF; outcomes with reliable change; the patient sees goals, homework, measures and the
// safety plan with the crisis line, never notes or raw risk text.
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
let app: unknown;
const NOTE = 'Transference noted when discussing her father; explore next time.';
const RISK_TEXT = 'Passive thoughts of not waking up, no plan';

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
      endsAt: new Date(new Date(startsAt).getTime() + 3_000_000),
      status: 'confirmed',
    },
  });
  const res = await as(doctor(), 'post', '/api/v1/encounters').send({ appointmentId: appt.id });
  expect(res.status).toBe(201);
  return res.body.data.id as string;
}
async function save(id: string, values: Record<string, unknown>) {
  const cur = (await as(doctor(), 'get', `/api/v1/encounters/${id}`)).body.data;
  const res = await as(doctor(), 'put', `/api/v1/encounters/${id}/draft`).send({
    version: cur.version,
    values: { ...cur.values, ...values },
  });
  expect(res.status).toBe(200);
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
const administer = (id: string, body: object) =>
  as(doctor(), 'post', `/api/v1/psych/encounters/${id}/administrations`).send(body);

const INTAKE = {
  'core.complaint': 'Low mood for three months',
  'psych.referralQuestion': 'Assessment of depression and treatment recommendation',
  'psych.problemFrequency': 'Most days',
  'psych.problemIntensity': 'Moderate to severe',
  'psych.problemDuration': 'Three months',
  'psych.functionalImpact': 'Stopped going to work twice a week',
  'psych.clientGoals': [{ goal: 'Return to full-time work' }],
  'psych.consentAssessment': true,
  'psych.riskScreen': 'NO_CURRENT_CONCERN',
  'psych.riskReview': 'Reviewed with the client',
  'psych.validityEffort': 'GOOD',
  'psych.validityCooperation': 'GOOD',
  'psych.validityFatigue': 'ADEQUATE',
  'psych.validityAttention': 'GOOD',
  'psych.validityRapport': 'GOOD',
  'psych.validityResponseStyle': 'Consistent, no over-reporting noted',
};
const SAFETY = {
  warningSigns: ['Not getting out of bed'],
  copingStrategies: ['Walk to the temple'],
  distractions: ['Cousin’s shop'],
  supportContacts: [{ name: 'Brother', phone: '+91 98765 43210' }],
  professionals: [],
  meansSafety: ['Tablets kept by my brother'],
};
const PLAN = {
  modality: 'CBT',
  problems: ['Low mood with withdrawal'],
  goals: ['Return to full-time work within 10 weeks'],
  sessionFrequency: 'Weekly',
  sessionCount: 12,
  interventions: 'Behavioural activation; cognitive restructuring',
  referrals: [{ to: 'PSYCHIATRY', reason: 'Medication review' }],
};

let first = '';
let second = '';

beforeAll(async () => {
  db = await startTestDb();
  process.env.DATABASE_URL = db.urlFor('mv_app');
  A = await buildTenant(db.su, 'A');
  // The other clinicians work in the same workspace, so the isolation checks below reach the
  // tenant / author rules rather than stopping at WORKSPACE_MISMATCH (Phase 10f).
  await db.su.doctor.updateMany({
    where: { id: { in: [A.ids.doctor as string, A.ids.otherDoctor as string] } },
    data: { specialization: 'Clinical Psychology', professionType: 'CLINICAL_PSYCHOLOGIST' },
  });
  await db.su.patient.update({ where: { id: patientId() }, data: { dob: new Date('1990-04-20'), gender: 'female' } });
  await db.su.patientAllergy.updateMany({
    where: { patientId: patientId() },
    data: { active: false, inactivatedBy: 'fixture', inactivatedAt: new Date(), inactivatedReason: 'fixture reset' },
  });
  // Both doctors hold the default grant and a separate PSYCHOTHERAPY_NOTES grant: isolation of
  // process notes must not depend on consent alone.
  for (const userId of [A.users.doctor.userId, A.ids.otherDoctorUser as string]) {
    await grantConsent(db.su, {
      patientId: patientId(),
      granteeUserId: userId,
      actorUserId: A.ids.patientUser as string,
    });
    await grantConsent(db.su, {
      patientId: patientId(),
      granteeUserId: userId,
      categories: ['PSYCHOTHERAPY_NOTES'],
      actorUserId: A.ids.patientUser as string,
    });
  }
  app = require('../../src/app.js');
  first = await newEncounter('2026-10-05T04:00:00Z');
}, 300_000);

afterAll(async () => {
  await db?.stop();
});

describe('psychology workspace', () => {
  test('a psychologist’s encounter opens in PSYCHOLOGY with no prescribing', async () => {
    const e = (await as(doctor(), 'get', `/api/v1/encounters/${first}`)).body.data;
    expect(e).toMatchObject({ workspace: 'PSYCHOLOGY', type: 'NEW', form: { id: 'psych.encounter', version: 1 } });
    expect(e.obligations.missing).toEqual(
      expect.arrayContaining(['psych.referralQuestion', 'psych.riskScreen', 'psych.riskReview']),
    );
    // Psychologists do not prescribe (§7.4: canPrescribeMedicines = false).
    const rx = await as(doctor(), 'post', '/api/v1/prescriptions/drafts').send({ encounterId: first });
    expect(rx.status).toBe(403);
  });

  test('registry: licensed instruments are not renderable — only external results; enabling needs a licence', async () => {
    const list = (await as(doctor(), 'get', '/api/v1/psych/instruments?workspace=PSYCHOLOGY')).body.data;
    expect(list.find((i: { id: string }) => i.id === 'phq9')).toMatchObject({
      renderable: true,
      scoring: { mode: 'ITEMS', itemCount: 9, riskItem: 9 },
    });
    expect(list.find((i: { id: string }) => i.id === 'bdi2')).toMatchObject({
      renderable: false,
      licenceStatus: 'LICENSED',
      scoring: null,
    });
    expect(list.every((i: { hasItemText: boolean }) => !i.hasItemText)).toBe(true);
    const refused = await administer(first, { mode: 'ITEMS', instrumentId: 'bdi2', items: [0, 1] });
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe('INSTRUMENT_NOT_ENABLED');
    const external = await administer(first, {
      mode: 'EXTERNAL',
      instrumentId: 'bdi2',
      rawScore: 24,
      interpretation: 'Administered by the referring clinic; report on file',
      // A fixed past date: the age at test (from DOB 1990-04-20) does not move with today.
      testDate: '2026-10-10',
    });
    expect(external.status).toBe(201);
    const ext = external.body.data.administrations[0];
    expect(ext).toMatchObject({
      instrumentId: 'bdi2',
      mode: 'EXTERNAL',
      rawScore: 24,
      responses: null,
      ageAtTest: '36;5',
    });
    // Only platform administrators edit the registry; a licensed instrument needs a licence reference.
    expect((await as(doctor(), 'put', '/api/v1/psych/instruments/bdi2').send({ enabled: true })).status).toBe(403);
    const pa = A.users.platform_admin;
    expect((await as(pa, 'put', '/api/v1/psych/instruments/bdi2').send({ enabled: true })).body.error.code).toBe(
      'LICENCE_REQUIRED',
    );
    const lic = await as(pa, 'put', '/api/v1/psych/instruments/bdi2').send({
      enabled: true,
      customerLicenceRef: 'LIC-SYN-0001',
    });
    expect(lic.body.data).toMatchObject({ enabled: true, renderable: true });
    expect((await as(pa, 'put', '/api/v1/psych/instruments/bdi2').send({ enabled: false })).body.data.renderable).toBe(
      false,
    );
    expect(await db.su.adminAudit.count({ where: { action: 'instrument.update', targetId: 'bdi2' } })).toBe(2);
  });

  test('PHQ-9 item 9 escalates: risk assessment, disposition and a safety plan are required before signing', async () => {
    const phq = await administer(first, { mode: 'ITEMS', instrumentId: 'phq9', items: [3, 3, 2, 2, 2, 1, 1, 1, 1] });
    expect(phq.status).toBe(201);
    expect(phq.body.data.administrations.at(-1)).toMatchObject({
      rawScore: 16,
      severityBand: 'moderately_severe',
      riskEscalation: true,
    });
    expect(phq.body.data.triggers).toEqual([{ source: 'PHQ9_ITEM9', detail: 'PHQ-9 item 9 answered above 0' }]);
    // Invalid responses are refused by the scorer.
    expect(
      (await administer(first, { mode: 'ITEMS', instrumentId: 'gad7', items: [4, 0, 0, 0, 0, 0, 0] })).body.error.code,
    ).toBe('INVALID_RESPONSES');
    const gad = await administer(first, { mode: 'ITEMS', instrumentId: 'gad7', items: [2, 2, 2, 2, 2, 0, 0] });
    const wrong = gad.body.data.administrations.at(-1).id;
    const voided = await as(doctor(), 'post', `/api/v1/psych/encounters/${first}/administrations/${wrong}/void`).send({
      reason: 'Entered for the wrong client',
    });
    expect(voided.body.data.administrations.find((a: { id: string }) => a.id === wrong)).toMatchObject({
      voided: true,
    });

    const saved = await save(first, INTAKE);
    expect(saved.obligations.missing).toEqual(
      expect.arrayContaining([
        'psych.riskIdeation',
        'psych.riskPlanIntent',
        'psych.riskMeans',
        'psych.riskDisposition',
      ]),
    );
    await reviews(first);
    expect((await sign(first)).body.error.code).toBe('OBLIGATIONS_MISSING');
    await save(first, {
      'psych.riskIdeation': RISK_TEXT,
      'psych.riskPlanIntent': 'No plan or intent',
      'psych.riskMeans': 'No access identified',
      'psych.riskHistory': 'None',
      'psych.riskProtective': 'Daughter, faith',
      'psych.riskDisposition': 'INCREASED_FREQUENCY',
    });
    const noPlan = await sign(first);
    expect(noPlan.status).toBe(422);
    expect(noPlan.body.error).toMatchObject({
      code: 'SAFETY_PLAN_REQUIRED',
      details: { triggers: [expect.objectContaining({ source: 'PHQ9_ITEM9' })] },
    });

    const sp = `/api/v1/psych/encounters/${first}/safety-plan`;
    const draft = await as(doctor(), 'put', sp).send({ content: { ...SAFETY, warningSigns: [] } });
    expect(draft.body.data.problems).toEqual(['Add at least one warning sign']);
    expect(
      (await as(doctor(), 'post', `${sp}/publish`).send({ version: draft.body.data.draft.version })).body.error.code,
    ).toBe('PLAN_INVALID');
    const fixed = await as(doctor(), 'put', sp).send({ version: draft.body.data.draft.version, content: SAFETY });
    const published = await as(doctor(), 'post', `${sp}/publish`).send({ version: fixed.body.data.draft.version });
    expect(published.body.data).toMatchObject({ current: { versionNo: 1 }, reviewedHere: true });
  });

  test('process notes: encrypted, author-only; others, administrators, the patient and the worker see nothing', async () => {
    const path = `/api/v1/psych/encounters/${first}/process-note`;
    const put = await as(doctor(), 'put', path).send({ text: NOTE });
    expect(put.body.data).toMatchObject({ text: NOTE, version: 1, locked: false });
    expect((await as(doctor(), 'get', path)).body.data.text).toBe(NOTE);
    // At rest: ciphertext only.
    const raw = await db.su.psychProcessNote.findFirstOrThrow({ where: { encounterId: first } });
    expect(Buffer.from(raw.ciphertext).toString('latin1')).not.toContain('Transference');
    // Another clinician at the same hospital, with every consent including PSYCHOTHERAPY_NOTES.
    const other = { ...doctor(), ...(await otherDoctorSession()) };
    expect((await as(other, 'get', path)).status).toBe(404);
    expect((await as(other, 'get', `/api/v1/psych/patients/${patientId()}/process-notes`)).body.data).toEqual([]);
    // Administrators and the patient: refused by role.
    for (const who of [A.users.hospital_admin, A.users.platform_admin, A.users.patient, A.users.nurse])
      expect((await as(who, 'get', `/api/v1/psych/patients/${patientId()}/process-notes`)).status).toBe(403);
    // The worker's connection (row-level bypass) and the AI read-only role get no rows.
    const worker = (require('../../src/config/prisma.js') as { $unscoped: PrismaClient }).$unscoped;
    expect(await worker.psychProcessNote.count()).toBe(0);
    const privileges = await db.su.$queryRaw<Array<{ ai: boolean; reporting: boolean }>>`
      SELECT has_table_privilege('mv_ai_ro', 'psych_process_notes', 'SELECT') AS ai,
             has_table_privilege('mv_readonly_reporting', 'psych_process_notes', 'SELECT') AS reporting`;
    expect(privileges).toEqual([{ ai: false, reporting: false }]);
    // Supervision only when the author grants it, and only until revoked.
    const grant = await as(doctor(), 'post', '/api/v1/psych/supervisions').send({
      supervisorUserId: A.ids.otherDoctorUser,
    });
    expect(grant.status).toBe(201);
    const seen = (await as(other, 'get', `/api/v1/psych/patients/${patientId()}/process-notes`)).body.data;
    expect(seen).toEqual([expect.objectContaining({ text: NOTE, own: false })]);
    await as(doctor(), 'post', `/api/v1/psych/supervisions/${grant.body.data.id}/revoke`).send({});
    expect((await as(other, 'get', `/api/v1/psych/patients/${patientId()}/process-notes`)).body.data).toEqual([]);
  });

  test('signing: the session signs, notes lock, and neither the record nor the timeline holds the notes', async () => {
    const signed = await sign(first);
    expect(signed.status).toBe(200);
    const note = await db.su.psychProcessNote.findFirstOrThrow({ where: { encounterId: first } });
    expect(note.lockedAt).not.toBeNull();
    expect(
      (
        await as(doctor(), 'put', `/api/v1/psych/encounters/${first}/process-note`).send({
          version: 1,
          text: 'rewrite',
        })
      ).body.error.code,
    ).toBe('ENCOUNTER_SIGNED');
    await expect(db.su.psychProcessNote.update({ where: { id: note.id }, data: { keyId: 'x' } })).rejects.toThrow(
      /locked/,
    );
    const version = await as(doctor(), 'get', `/api/v1/encounters/${first}/versions/1`);
    expect(JSON.stringify(version.body)).not.toContain('Transference');
    const timeline = await as(doctor(), 'get', `/api/v1/patients/${patientId()}/timeline`);
    expect(timeline.status).toBe(200);
    expect(JSON.stringify(timeline.body)).not.toContain('Transference');
    const sections = await db.su.encounterSection.findMany({ where: { encounterId: first } });
    expect(JSON.stringify(sections)).not.toContain('Transference');
    // Signed administrations are frozen.
    const adm = await db.su.instrumentAdministration.findFirstOrThrow({
      where: { encounterId: first, voidedAt: null, instrumentId: 'phq9' },
    });
    await expect(
      db.su.instrumentAdministration.update({
        where: { id: adm.id },
        data: { voidedAt: new Date(), voidedBy: 'x', voidReason: 'later' },
      }),
    ).rejects.toThrow(/signed encounter/);
  });

  test('a session: treatment plan versioned (PDF), safety plan reviewed, outcomes with reliable change', async () => {
    // A reviewer records the PHQ-9 SD and reliability with their source (synthetic values here).
    await as(A.users.platform_admin, 'put', '/api/v1/psych/instruments/phq9').send({
      reliabilityData: { sd: 5, reliability: 0.84, source: 'Synthetic test values (not for clinical use)' },
    });
    second = await newEncounter('2026-10-12T04:00:00Z');
    await administer(second, { mode: 'ITEMS', instrumentId: 'phq9', items: [1, 1, 1, 1, 1, 1, 1, 1, 0] });
    await save(second, {
      'core.complaint': 'Session 2',
      'psych.riskScreen': 'NO_CURRENT_CONCERN',
      'psych.riskReview': 'No current thoughts of self-harm',
      'psych.modality': 'CBT',
      'psych.delivery': 'IN_PERSON',
      'psych.durationMin': 50,
      'psych.interventions': 'Activity scheduling',
      'psych.homeworkSet': 'Plan two pleasant activities this week',
      ...Object.fromEntries(Object.entries(INTAKE).filter(([k]) => k.startsWith('psych.validity'))),
    });
    const tp = `/api/v1/psych/encounters/${second}/treatment-plan`;
    let d = await as(doctor(), 'put', tp).send({ content: PLAN });
    const v1 = await as(doctor(), 'post', `${tp}/publish`).send({ version: d.body.data.draft.version });
    expect(v1.body.data.current).toMatchObject({ versionNo: 1 });
    d = await as(doctor(), 'put', tp).send({ content: { ...PLAN, sessionCount: 16 } });
    expect((await as(doctor(), 'post', `${tp}/publish`).send({ version: d.body.data.draft.version })).status).toBe(400);
    const v2 = await as(doctor(), 'post', `${tp}/publish`).send({
      version: d.body.data.draft.version,
      reasonForChange: 'Extended after review of progress',
    });
    const planId = v2.body.data.planId;
    const diff = await as(doctor(), 'get', `/api/v1/psych/treatment-plans/${planId}/versions/2`);
    expect(diff.body.data.changes).toEqual([{ path: 'sessionCount', kind: 'changed', before: 12, after: 16 }]);
    // The safety plan reviewed unchanged in this session.
    const rev = await as(doctor(), 'post', `/api/v1/psych/encounters/${second}/safety-plan/review`).send({});
    expect(rev.body.data).toMatchObject({ reviewedHere: true, current: { versionNo: 1 } });
    await reviews(second);
    expect((await sign(second)).status).toBe(200);

    const s = (await as(doctor(), 'get', `/api/v1/psych/patients/${patientId()}/summary`)).body.data;
    expect(s.sessions).toBe(2);
    const phq = s.outcomes.find((o: { instrumentId: string }) => o.instrumentId === 'phq9');
    expect(phq.points.map((p: { raw: number }) => p.raw)).toEqual([16, 8]);
    // (8 − 16) / √(2·(5·√0.16)²) = −8 / 2.83 = −2.83 → reliable improvement.
    expect(phq.reliableChange).toEqual({ rci: -2.83, reliable: true, direction: 'improved' });
    expect(s.outcomes.find((o: { instrumentId: string }) => o.instrumentId === 'bdi2').points[0]).toMatchObject({
      raw: 24,
      external: true,
    });
    expect(s).toMatchObject({ lastDisposition: null, treatmentPlan: { versionNo: 2 }, safetyPlan: { versionNo: 1 } });

    const { drainOutbox } = await import('../../src/platform/outbox/drain.ts');
    const worker = (require('../../src/config/prisma.js') as { $unscoped: PrismaClient }).$unscoped;
    await db.su.outboxEvent.updateMany({
      where: { topic: { not: 'document.render' }, processedAt: null },
      data: { processedAt: new Date() },
    });
    expect((await drainOutbox(worker)).failed).toBe(0);
    const docs = await db.su.clinicalDocument.findMany({
      where: { generatedKind: 'TREATMENT_PLAN', sourceId: planId },
      orderBy: { sourceVersion: 'asc' },
    });
    expect(docs.map((x) => [x.sourceVersion, x.sourceType])).toEqual([
      [1, 'treatment_plan'],
      [2, 'treatment_plan'],
    ]);
  });

  test('the patient: goals, homework check-in (P4), measures, safety plan with the crisis line — no notes, no raw risk text', async () => {
    const me = await as(A.users.patient, 'get', '/api/v1/psych/me');
    expect(me.status).toBe(200);
    expect(me.body.data).toMatchObject({
      goals: ['Return to full-time work within 10 weeks'],
      modality: 'CBT',
      homework: { text: 'Plan two pleasant activities this week', checkIn: null },
      safetyPlan: { versionNo: 1, content: { warningSigns: ['Not getting out of bed'] } },
      crisisLines: [{ name: 'Tele-MANAS', number: '14416' }],
    });
    const body = JSON.stringify(me.body);
    expect(body).not.toContain('Transference');
    expect(body).not.toContain(RISK_TEXT);
    expect(
      (await as(A.users.patient, 'post', '/api/v1/psych/me/homework').send({ status: 'PARTLY_DONE' })).body.data,
    ).toEqual({ recorded: true });
    expect((await as(A.users.patient, 'get', '/api/v1/psych/me')).body.data.homework.checkIn).toBe('PARTLY_DONE');
    const obs = await db.su.clinicalObservation.findFirstOrThrow({
      where: { patientId: patientId(), code: 'psych.homework' },
    });
    expect(obs).toMatchObject({ provenance: 'P4_PATIENT_REPORTED' });
    // The patient's own process-note and supervision routes are refused.
    expect((await as(A.users.patient, 'get', `/api/v1/psych/encounters/${first}/process-note`)).status).toBe(403);
  });
});

/** A session for the hospital's second doctor (the world builds one without a session). */
async function otherDoctorSession() {
  const { sessionFor } = await import('./helpers/world.ts');
  const s = await sessionFor(db.su, A.ids.otherDoctorUser as string, 'doctor', A.hospitalId);
  return { userId: s.userId, cookie: s.cookie, csrf: s.csrf, session: s.session };
}
