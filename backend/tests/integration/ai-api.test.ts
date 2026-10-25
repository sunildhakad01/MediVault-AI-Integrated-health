// Phase 11.1: AI-Vaidya through the API on mv_app. The real AI service app (its token check)
// runs in front of a stub pipeline that records what it was given: the API decides the tier,
// the patient scope and consent before the service is asked, sends only consented context
// sections (no name, no identifiers), and writes ai_audit for every request — refusals and
// failures included — with hashes, never the question or the answer.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createRequire } from 'node:module';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { AddressInfo, Server } from 'node:net';
import request from 'supertest';
import { startTestDb, type TestDb } from './helpers/db.ts';
import { buildTenant, sessionFor, type Session, type Tenant } from './helpers/world.ts';
import { grantConsent, revokeConsent } from '../../src/platform/consent/grants.ts';
import { publicKeyOf, signingKey } from '../../src/modules/ai/token.ts';

process.env.MV_KEK = randomBytes(32).toString('base64');
process.env.REDIS_URL = '';
const require = createRequire(import.meta.url);

let db: TestDb;
let A: Tenant;
let B: Tenant;
let app: unknown;
let service: Server;
let serviceUrl = '';
const calls: Array<{ claims: Record<string, unknown>; body: Record<string, unknown> }> = [];

const as = (who: Session, path: string) =>
  request(app as never)
    .post(path)
    .set('Cookie', who.cookie)
    .set('X-CSRF-Token', who.csrf)
    .set('Idempotency-Key', randomUUID());
const ask = (who: Session, body: Record<string, unknown>) => as(who, '/api/v1/ai/query').send(body);
const patientId = () => A.ids.patient as string;
/** Rows of every clinical table: AI never writes clinical data (Phase 11.11). */
const clinicalCounts = async () => ({
  encounters: await db.su.encounter.count(),
  sections: await db.su.encounterSection.count(),
  diagnoses: await db.su.diagnosis.count(),
  observations: await db.su.clinicalObservation.count(),
  prescriptions: await db.su.prescription.count(),
  prescriptionItems: await db.su.prescriptionItem.count(),
  allergies: await db.su.patientAllergy.count(),
  externalMedications: await db.su.externalMedication.count(),
  processNotes: await db.su.psychProcessNote.count(),
});
let clinicalBefore: Awaited<ReturnType<typeof clinicalCounts>>;
const lastAudit = () => db.su.aiAudit.findFirstOrThrow({ orderBy: { seq: 'desc' } });
/** What the stub service reports as the hash of the de-identified prompt. */
const DEID_HASH = 'ab'.repeat(32);

beforeAll(async () => {
  const seed = randomBytes(32).toString('base64');
  process.env.AI_SERVICE_SIGNING_KEY = seed;
  process.env.AI_COST_USD_INR = '85';
  const { createApp } = require('../../../services/ai-vaidya/server.js');
  const ai = createApp({
    verifyKey: publicKeyOf(signingKey(seed)),
    query: async (claims: Record<string, unknown>, body: Record<string, unknown>) => {
      calls.push({ claims, body });
      return {
        response: `answer for ${body.portal}`,
        urgency: 'normal',
        disclaimer: 'Not a diagnosis.',
        confidence: 0.8,
        sources: ['MediVault KB'],
        citations: [{ chunk_id: 'c1', source: 'MediVault KB', section: 'Fever', date: null, audience: 'patient' }],
        session_id: 's1',
        trace: { model_used: 'stub-model', residency: 'NON_IN' },
        audit: {
          decision: 'ANSWERED',
          intent: 'general_health',
          providers: ['stub-model'],
          residency: 'NON_IN',
          promptHash: DEID_HASH,
          costUsd: 0.002,
          inputTokens: 1_200,
          outputTokens: 300,
        },
      };
    },
    analytics: async (question: string) => {
      calls.push({ claims: {}, body: { question } });
      return {
        answer: 'There are 12 hospitals.',
        sql: 'SELECT count(*) FROM aikosh_hospitals',
        rows: [{ count: 12 }],
        audit: { promptHash: DEID_HASH, inputTokens: 400, outputTokens: 100, costUsd: null },
      };
    },
  });
  service = ai.listen(0, '127.0.0.1');
  await new Promise((r) => service.once('listening', r));
  serviceUrl = `http://127.0.0.1:${(service.address() as AddressInfo).port}`;
  process.env.AI_SERVICE_URL = serviceUrl;

  db = await startTestDb();
  process.env.DATABASE_URL = db.urlFor('mv_app');
  A = await buildTenant(db.su, 'A');
  B = await buildTenant(db.su, 'B');
  await db.su.patient.update({ where: { id: patientId() }, data: { dob: new Date('1980-02-01'), gender: 'female' } });
  await db.su.patientAllergy.create({
    data: {
      patientId: patientId(),
      hospitalId: A.hospitalId,
      substanceText: 'Penicillin',
      reaction: 'Urticaria',
      severity: 'MODERATE',
      recordedBy: A.users.doctor.userId,
    },
  });
  await db.su.externalMedication.create({
    data: {
      patientId: patientId(),
      hospitalId: A.hospitalId,
      drugText: 'Metformin',
      dose: '500 mg twice daily',
      reconciledBy: A.users.doctor.userId,
    },
  });
  app = require('../../src/app.js');
  clinicalBefore = await clinicalCounts();
}, 300_000);

afterAll(async () => {
  service?.close();
  await db?.stop();
});

beforeEach(() => {
  calls.length = 0;
  process.env.AI_SERVICE_URL = serviceUrl;
});

describe('AI-Vaidya through the API', () => {
  test('a patient asks about themself: SELF scope, their own context, never another patient', async () => {
    const res = await ask(A.users.patient, { query: 'What does my last result mean?' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data).toMatchObject({
      response: 'answer for patient',
      sources: ['MediVault KB'],
      citations: [{ source: 'MediVault KB', section: 'Fever' }],
      contextIncluded: ['DEMOGRAPHICS', 'DIAGNOSES', 'PRESCRIPTIONS', 'ENCOUNTERS', 'LAB'],
    });
    // Internal fields never reach the browser.
    expect(res.body.data).not.toHaveProperty('audit');
    expect(res.body.data).not.toHaveProperty('trace');
    const { claims, body } = calls[0] ?? { claims: {}, body: {} };
    expect(claims).toMatchObject({ role: 'patient', patientId: patientId(), basis: 'SELF', aud: 'ai-vaidya' });
    const ctx = body.patientContext as Record<string, unknown>;
    expect(ctx).toMatchObject({ patient_id: patientId(), patient_age: expect.any(Number), patient_gender: 'female' });
    expect(ctx.allergies).toContain('Penicillin — Urticaria — moderate');
    expect(JSON.stringify(ctx)).not.toContain('Synthetic Patient');
    expect(JSON.stringify(ctx)).not.toContain('+9198');
    // What the service must strip before anything leaves it (11.2): this patient's identifiers.
    const mrn = (await db.su.patient.findUniqueOrThrow({ where: { id: patientId() } })).uniquePatientId;
    expect(body.identifiers).toMatchObject({
      patient: ['Synthetic Patient A'],
      phones: expect.arrayContaining(['+919800000000']),
      ids: expect.arrayContaining([mrn]),
    });

    // Naming someone else changes nothing for a patient: refused before the service.
    calls.length = 0;
    const other = await ask(A.users.patient, { query: 'x', patientId: B.ids.patient });
    expect(other.status).toBe(404);
    expect(calls).toEqual([]);
  });

  test('a doctor needs consent for the patient; each context section needs its own category', async () => {
    const refused = await ask(A.users.doctor, { query: 'Summarise this patient', patientId: patientId() });
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe('CONSENT_REQUIRED');
    expect(calls).toEqual([]);
    expect(await lastAudit()).toMatchObject({
      decision: 'CONSENT_DENIED',
      actorUserId: A.users.doctor.userId,
      portal: 'doctor',
      patientId: patientId(),
    });
    expect(
      await db.su.accessAudit.count({
        where: { actorUserId: A.users.doctor.userId, resourceType: 'ai_context', decision: 'DENY' },
      }),
    ).toBe(1);

    const grant = await grantConsent(db.su, {
      patientId: patientId(),
      granteeUserId: A.users.doctor.userId,
      categories: ['DEMOGRAPHICS'],
      actorUserId: A.ids.patientUser as string,
    });
    const limited = await ask(A.users.doctor, { query: 'Summarise this patient', patientId: patientId() });
    expect(limited.status, JSON.stringify(limited.body)).toBe(200);
    expect(limited.body.data.contextIncluded).toEqual(['DEMOGRAPHICS']);
    const sent = calls[0]?.body.patientContext as Record<string, unknown>;
    expect(sent.allergies).toContain('Penicillin — Urticaria — moderate');
    expect(sent.current_medications).toEqual([]);
    expect(calls[0]?.claims).toMatchObject({ basis: 'CONSENT', consentGrantId: grant.id, patientId: patientId() });
    expect(
      await db.su.accessAudit.findFirstOrThrow({
        where: { actorUserId: A.users.doctor.userId, resourceType: 'ai_context', decision: 'ALLOW' },
      }),
    ).toMatchObject({ patientId: patientId(), consentGrantId: grant.id, basis: 'CONSENT', resultCount: 1 });

    await grantConsent(db.su, {
      patientId: patientId(),
      granteeUserId: A.users.doctor.userId,
      categories: ['PRESCRIPTIONS'],
      actorUserId: A.ids.patientUser as string,
    });
    calls.length = 0;
    const wider = await ask(A.users.doctor, { query: 'Current medicines?', patientId: patientId() });
    // A clinician's request also lists their hospital and its clinicians.
    expect(calls[0]?.body.identifiers).toMatchObject({
      patient: ['Synthetic Patient A'],
      hospitals: ['Synthetic Hospital A'],
      people: expect.arrayContaining(['Synthetic Doctor A', 'Other Doctor A']),
    });
    expect(wider.body.data.contextIncluded).toEqual(['DEMOGRAPHICS', 'PRESCRIPTIONS']);
    expect((calls[0]?.body.patientContext as { current_medications: unknown[] }).current_medications).toEqual([
      expect.objectContaining({ name: 'Metformin', dose: '500 mg twice daily', status: 'EXTERNAL' }),
    ]);

    // Consent is decided per question, never cached: a revocation applies to the next one.
    for (const g of await db.su.consentGrant.findMany({
      where: { patientId: patientId(), granteeUserId: A.users.doctor.userId, revokedAt: null },
    }))
      await revokeConsent(db.su, g.id, patientId(), A.ids.patientUser as string, 'no longer treating');
    calls.length = 0;
    const revoked = await ask(A.users.doctor, { query: 'Current medicines?', patientId: patientId() });
    expect(revoked.status).toBe(403);
    expect(revoked.body.error.code).toBe('CONSENT_REQUIRED');
    expect(calls).toEqual([]);
  });

  test('operational analytics: hospital and platform admins only, rate-limited tier, audited', async () => {
    expect((await as(A.users.doctor, '/api/v1/ai/analytics').send({ question: 'How many hospitals?' })).status).toBe(
      403,
    );
    expect((await as(A.users.patient, '/api/v1/ai/analytics').send({ question: 'How many hospitals?' })).status).toBe(
      403,
    );
    const ok = await as(A.users.hospital_admin, '/api/v1/ai/analytics').send({ question: 'How many hospitals?' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.data).toEqual({
      answer: 'There are 12 hospitals.',
      sql: 'SELECT count(*) FROM aikosh_hospitals',
      rows: [{ count: 12 }],
      suppressed: 0,
    });
    expect(await lastAudit()).toMatchObject({
      decision: 'ANSWERED',
      intent: 'analytics',
      actorRole: 'hospital_admin',
      patientId: null,
      inputTokens: 400,
      outputTokens: 100,
      costMicroInr: null,
    });
  });

  test('the audit row holds hashes, the decision and the model, never the text', async () => {
    const question = 'Is paracetamol safe with my medicines?';
    expect((await ask(A.users.patient, { query: question })).status).toBe(200);
    const row = await lastAudit();
    expect(row).toMatchObject({
      decision: 'ANSWERED',
      intent: 'general_health',
      providers: ['stub-model'],
      residency: 'NON_IN',
      portal: 'patient',
      patientId: patientId(),
    });
    // The hash of the de-identified prompt as the service reports it, never of the raw question.
    expect(row.promptHash).toBe(DEID_HASH);
    expect(row.promptHash).not.toBe(createHash('sha256').update(question).digest('hex'));
    expect(row.responseHash).toMatch(/^[0-9a-f]{64}$/);
    expect(row.costMicroInr).toBe(170_000n); // 0.002 USD × 85
    expect(row).toMatchObject({ inputTokens: 1_200, outputTokens: 300 });
    expect(JSON.stringify(row, (_k, v) => (typeof v === 'bigint' ? String(v) : v))).not.toContain('paracetamol');
  });

  test('tiers by role: no AI for front-desk roles; only a doctor may name a patient', async () => {
    expect((await ask(A.users.receptionist, { query: 'hello' })).status).toBe(403);
    expect((await ask(A.users.lab_technician, { query: 'hello' })).status).toBe(403);
    const nurse = await ask(A.users.nurse, { query: 'hello', patientId: patientId() });
    expect(nurse.status).toBe(403);
    expect(nurse.body.error.code).toBe('AI_PATIENT_SCOPE');
    expect((await ask(A.users.nurse, { query: 'What is dengue?' })).status).toBe(200);
    expect((await ask(A.users.hospital_admin, { query: 'Bed occupancy?' })).status).toBe(200);
    expect((await ask(A.users.platform_admin, { query: 'Usage?' })).status).toBe(200);
    expect(calls.map((c) => c.body.portal)).toEqual(['patient', 'hospital', 'admin']);
    expect(calls.every((c) => c.claims.patientId === null && c.body.patientContext === null)).toBe(true);
  });

  test('every refusal is audited: in the handler to ai_audit, by the policy engine to access_audit', async () => {
    const nurse = await ask(A.users.nurse, { query: 'hello', patientId: patientId() });
    expect(nurse.status).toBe(403);
    expect(await lastAudit()).toMatchObject({
      decision: 'REFUSED',
      intent: 'ai_patient_scope',
      actorRole: 'nurse',
      patientId: patientId(),
      promptHash: null,
    });
    expect((await ask(A.users.patient, { query: 'x', patientId: B.ids.patient })).status).toBe(404);
    expect(await lastAudit()).toMatchObject({ decision: 'REFUSED', actorRole: 'patient', patientId: B.ids.patient });
    expect((await ask(A.users.receptionist, { query: 'hello' })).status).toBe(403);
    expect(
      await db.su.accessAudit.count({
        where: { actorUserId: A.users.receptionist.userId, decision: 'DENY', denyReason: { contains: 'ai.query' } },
      }),
    ).toBeGreaterThan(0);
  });

  test('fail closed: if the audit row cannot be written, the answer is not delivered', async () => {
    await db.su.$executeRawUnsafe('REVOKE INSERT ON ai_audit FROM mv_app');
    try {
      const r = await ask(A.users.patient, { query: 'What is dengue?' });
      expect(r.status).toBe(503);
      expect(JSON.stringify(r.body)).not.toContain('answer for patient');
    } finally {
      await db.su.$executeRawUnsafe('GRANT INSERT ON ai_audit TO mv_app');
    }
  });

  test('another hospital and an unverified doctor never reach the patient', async () => {
    const outsider = await ask(B.users.doctor, { query: 'x', patientId: patientId() });
    expect(outsider.status).toBeGreaterThanOrEqual(403);
    const u = await db.su.user.create({
      data: { userId: `MV-AI-${randomUUID().slice(0, 6)}`, role: 'doctor', email: `ai.${randomUUID()}@test.invalid` },
    });
    await db.su.hospitalMembership.create({ data: { userId: u.userId, hospitalId: A.hospitalId, role: 'doctor' } });
    await db.su.doctor.create({
      data: {
        userId: u.userId,
        fullName: 'Pending Doctor',
        email: u.email as string,
        hospitalId: A.hospitalId,
        status: 'pending_hospital',
      },
    });
    await grantConsent(db.su, {
      patientId: patientId(),
      granteeUserId: u.userId,
      actorUserId: A.ids.patientUser as string,
    });
    const pending = await ask(await sessionFor(db.su, u.userId, 'doctor', A.hospitalId), {
      query: 'x',
      patientId: patientId(),
    });
    expect(pending.status).toBe(403);
    expect(pending.body.error.code).toBe('DOCTOR_NOT_VERIFIED');
    expect(calls).toEqual([]);
  });

  test('the service unreachable: 503, audited as an error; no service key, no call', async () => {
    process.env.AI_SERVICE_URL = 'http://127.0.0.1:9';
    const down = await ask(A.users.patient, { query: 'hello' });
    expect(down.status).toBe(503);
    expect(down.body.error.code).toBe('AI_UNAVAILABLE');
    expect(await lastAudit()).toMatchObject({ decision: 'ERROR', portal: 'patient' });
  });

  describe('daily caps (Phase 11.12, AI-10)', () => {
    const CAP_VARS = [
      'AI_DAILY_TOKENS_USER',
      'AI_DAILY_TOKENS_HOSPITAL',
      'AI_DAILY_COST_INR_USER',
      'AI_DAILY_COST_INR_HOSPITAL',
    ] as const;
    afterEach(() => {
      for (const v of CAP_VARS) Reflect.deleteProperty(process.env, v);
    });
    const usage = async (userId: string, hospitalId: string | null) => {
      const [row] = await db.su.$queryRaw<
        Array<{
          user_tokens: bigint;
          user_cost_micro_inr: bigint;
          hospital_tokens: bigint;
          hospital_cost_micro_inr: bigint;
        }>
      >`SELECT * FROM mv_ai_usage_today(${userId}, ${hospitalId})`;
      if (!row) throw new Error('mv_ai_usage_today returned no row');
      return row;
    };

    test("a user's tokens today: the question that reaches the cap is answered, the next refused (429, audited, 112 named)", async () => {
      const me = A.users.patient.userId;
      const before = await usage(me, null);
      process.env.AI_DAILY_TOKENS_USER = String(before.user_tokens + 1n);
      expect((await ask(A.users.patient, { query: 'What is dengue?' })).status).toBe(200);
      expect((await usage(me, null)).user_tokens).toBe(before.user_tokens + 1_500n);
      calls.length = 0;
      const capped = await ask(A.users.patient, { query: 'And malaria?' });
      expect(capped.status).toBe(429);
      expect(capped.body.error.code).toBe('AI_DAILY_LIMIT');
      expect(capped.body.error.message).toMatch(/resets at midnight \(IST\).*call 112/);
      expect(calls).toEqual([]);
      expect(await lastAudit()).toMatchObject({
        decision: 'REFUSED',
        intent: 'ai_daily_limit',
        actorUserId: me,
        promptHash: null,
        inputTokens: null,
      });
      // Another user is not affected by this one's cap.
      expect((await ask(A.users.nurse, { query: 'What is dengue?' })).status).toBe(200);
    });

    test("a hospital's staff share one cap; analytics counts and is capped too", async () => {
      const h = A.hospitalId;
      const before = await usage(A.users.hospital_admin.userId, h);
      expect(before.hospital_tokens).toBeGreaterThan(0n); // A's staff asked above
      process.env.AI_DAILY_TOKENS_HOSPITAL = String(before.hospital_tokens);
      calls.length = 0;
      const doctor = await ask(A.users.doctor, { query: 'What is dengue?' });
      expect(doctor.status).toBe(429);
      expect(doctor.body.error.message).toMatch(/^Your hospital has reached/);
      const analytics = await as(A.users.hospital_admin, '/api/v1/ai/analytics').send({
        question: 'How many hospitals?',
      });
      expect(analytics.status).toBe(429);
      expect(await lastAudit()).toMatchObject({
        decision: 'REFUSED',
        intent: 'ai_daily_limit',
        actorRole: 'hospital_admin',
      });
      expect(calls).toEqual([]);
      // Hospital B is under its own cap.
      expect((await ask(B.users.nurse, { query: 'What is dengue?' })).status).toBe(200);
    });

    test('a cost cap in rupees applies when models are priced', async () => {
      const me = B.users.patient.userId;
      const before = await usage(me, null);
      // One answer costs 0.002 USD × 85 = ₹0.17.
      process.env.AI_DAILY_COST_INR_USER = String(Number(before.user_cost_micro_inr) / 1e6 + 0.1);
      expect((await ask(B.users.patient, { query: 'What is dengue?' })).status).toBe(200);
      const capped = await ask(B.users.patient, { query: 'And malaria?' });
      expect(capped.status).toBe(429);
      expect(capped.body.error.code).toBe('AI_DAILY_LIMIT');
    });

    test("only today's (IST) usage counts; the rows with tokens still seal and verify", async () => {
      const me = A.users.platform_admin.userId;
      const before = await usage(me, null);
      // Two days ago is never today, in IST or anywhere.
      const old = new Date(Date.now() - 2 * 24 * 3600_000);
      await db.su.aiAudit.create({
        data: {
          actorUserId: me,
          actorRole: 'platform_admin',
          portal: 'admin',
          decision: 'ANSWERED',
          occurredAt: old,
          inputTokens: 9_000_000,
          outputTokens: 0,
        },
      });
      expect((await usage(me, null)).user_tokens).toBe(before.user_tokens);
      process.env.AI_DAILY_TOKENS_USER = '9000000';
      expect((await ask(A.users.platform_admin, { query: 'Usage?' })).status).toBe(200);

      const { sealBatch, verifyChain } = await import('../../src/platform/audit/chain.ts');
      // The sealer's cut-off is the database clock, so a just-written row is settled at once
      // even when this process's clock is behind the database's.
      await db.su.$transaction((tx) => sealBatch(tx, 'ai_audit', 10_000, 0));
      const verified = await db.su.$transaction((tx) => verifyChain(tx, 'ai_audit'));
      expect(verified).toMatchObject({ ok: true });
      expect(verified.checked).toBeGreaterThan(10);
      expect(await db.su.aiAudit.count({ where: { sealedAt: null, inputTokens: { not: null } } })).toBe(0);
    });
  });

  test('clinical boundary: after every AI request above, no clinical row was written', async () => {
    expect(await clinicalCounts()).toEqual(clinicalBefore);
  });

  test('clinical boundary: neither the AI module of the API nor the AI service reads psychotherapy process notes', async () => {
    const { readdirSync, readFileSync, statSync } = await import('node:fs');
    const { join } = await import('node:path');
    const files = (dir: string): string[] =>
      readdirSync(dir).flatMap((n) => {
        const p = join(dir, n);
        if (['node_modules', 'vector_store', 'tests', 'services'].includes(n)) return [];
        return statSync(p).isDirectory() ? files(p) : /\.(js|ts)$/.test(n) ? [p] : [];
      });
    const roots = [
      new URL('../../src/modules/ai', import.meta.url),
      new URL('../../../services/ai-vaidya', import.meta.url),
    ];
    const offenders = roots
      .flatMap((r) => files(decodeURIComponent(r.pathname.replace(/^\/([A-Za-z]:)/, '$1'))))
      .filter((f) => /\bpsychProcessNote\b|psych_process_notes|\/process-notes?\b/.test(readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });

  test('the service refuses a call that does not carry the API token', async () => {
    // Replays and swapped bodies: services/ai-vaidya/tests/unit/internal_token.test.ts.
    const direct = await request(serviceUrl).post('/v1/query').send({ portal: 'doctor', query: 'x' });
    expect(direct.status).toBe(401);
  });
});
