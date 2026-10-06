// Phase 9.6: the patient timeline (§7.0.10) and patient search (§7.0.11) through the API on
// mv_app: per-category consent, psychology redaction, drafts private, stable cursor paging;
// search kinds, tenant relationship, clinician consent filter, one audit row per search.
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createRequire } from 'node:module';
import { randomBytes } from 'node:crypto';
import request from 'supertest';
import type { ConsentCategory } from '@prisma/client';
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

const get = (who: Session, path: string) =>
  request(app as never)
    .get(path)
    .set('Cookie', who.cookie);

async function consent(granteeUserId: string, categories?: ConsentCategory[]) {
  await db.su.consentGrant.updateMany({
    where: { patientId: A.ids.patient as string, granteeUserId, revokedAt: null },
    data: { revokedAt: new Date(), revokedBy: 'test', revokeReason: 'test reset' },
  });
  await grantConsent(db.su, {
    patientId: A.ids.patient as string,
    granteeUserId,
    actorUserId: A.ids.patientUser as string,
    ...(categories && { categories }),
  });
}

/** A signed encounter written directly (record, sealed version, diagnosis). */
async function signedEncounter(
  doctorId: string,
  doctorUserId: string,
  workspace: 'GENERAL' | 'PSYCHOLOGY',
  at: string,
  icd10: string | null,
) {
  const rec = await db.su.clinicalRecord.create({
    data: {
      hospitalId: A.hospitalId,
      patientId: A.ids.patient as string,
      workspace,
      kind: 'encounter',
      createdBy: doctorUserId,
    },
  });
  const v = await db.su.clinicalRecordVersion.create({
    data: {
      recordId: rec.id,
      hospitalId: A.hospitalId,
      versionNo: 1,
      contentHash: 'a'.repeat(64),
      signedBy: doctorUserId,
      signatureMethod: 'STEP_UP_REAUTH_V1',
      sealed: false,
    },
  });
  const enc = await db.su.encounter.create({
    data: {
      hospitalId: A.hospitalId,
      patientId: A.ids.patient as string,
      clinicianId: doctorId,
      workspace,
      type: 'NEW',
      formDefinitionId: 'general.encounter',
      formDefinitionVersion: 1,
      createdBy: doctorUserId,
      createdAt: new Date(at),
      status: 'SIGNED',
      signedAt: new Date(at),
      signedBy: doctorUserId,
      recordId: rec.id,
      signedVersionNo: 1,
    },
  });
  await db.su.diagnosis.create({
    data: {
      recordVersionId: v.id,
      encounterId: enc.id,
      hospitalId: A.hospitalId,
      patientId: A.ids.patient as string,
      rank: 'PRIMARY',
      display: workspace === 'PSYCHOLOGY' ? 'Synthetic psychology finding' : 'Fixture concept',
      ...(icd10 ? { icd10Code: icd10 } : { uncodedReason: 'fixture' }),
    },
  });
  await db.su.clinicalRecordVersion.update({ where: { id: v.id }, data: { sealed: true } });
  return enc;
}

let generalId = '';
let psychId = '';

beforeAll(async () => {
  db = await startTestDb();
  process.env.DATABASE_URL = db.urlFor('mv_app');
  A = await buildTenant(db.su, 'A');
  B = await buildTenant(db.su, 'B');
  app = require('../../src/app.js');
  generalId = (
    await signedEncounter(A.ids.doctor as string, A.users.doctor.userId, 'GENERAL', '2026-11-03T05:00:00Z', 'Z00.0')
  ).id;
  psychId = (
    await signedEncounter(A.ids.otherDoctor as string, A.ids.user as string, 'PSYCHOLOGY', '2026-11-04T05:00:00Z', null)
  ).id;
  await db.su.clinicalImage.updateMany({
    where: { id: A.ids.clinical_image as string },
    data: { showToPatient: false },
  });
}, 300_000);

afterAll(async () => {
  await db?.stop();
});

describe('patient timeline', () => {
  const path = () => `/api/v1/patients/${A.ids.patient}/timeline`;

  test('no consent → 403; ENCOUNTERS only → only those categories, the rest reported hidden', async () => {
    expect((await get(A.users.doctor, path())).status).toBe(403);
    await consent(A.users.doctor.userId, ['ENCOUNTERS']);
    const res = await get(A.users.doctor, path());
    expect(res.status).toBe(200);
    const types = new Set(res.body.data.events.map((e: { type: string }) => e.type));
    expect([...types].sort()).toEqual(['appointment', 'encounter', 'follow_up']);
    expect(res.body.data.hiddenCategories.sort()).toEqual([
      'CLINICAL_PHOTOS',
      'DIAGNOSES',
      'DOCUMENTS',
      'LAB',
      'PRESCRIPTIONS',
    ]);
    // The psychology session by a colleague, without PSYCHOLOGY_SUMMARY consent: only that it happened.
    expect(res.body.data.events.find((e: { ref: { id: string } }) => e.ref.id === psychId)).toMatchObject({
      title: 'Psychology session',
      detail: null,
      workspace: 'PSYCHOLOGY',
    });
    // My own draft (the world's) is listed for me as a draft.
    expect(res.body.data.events.find((e: { ref: { id: string } }) => e.ref.id === A.ids.encounter)).toMatchObject({
      title: 'General encounter (draft)',
    });
  });

  test('full consent → every category, newest first; psychology shown in full', async () => {
    await consent(A.users.doctor.userId);
    const res = await get(A.users.doctor, `${path()}?limit=100`);
    const ev = res.body.data.events as Array<{ type: string; at: string; title: string; ref: { id: string } }>;
    expect(new Set(ev.map((e) => e.type))).toEqual(
      new Set([
        'appointment',
        'encounter',
        'diagnosis',
        'prescription',
        'investigation',
        'clinical_image',
        'follow_up',
        'document',
      ]),
    );
    expect(ev.map((e) => e.at)).toEqual([...ev.map((e) => e.at)].sort().reverse());
    expect(ev.find((e) => e.ref.id === psychId && e.type === 'encounter')?.title).toBe('Psychology encounter');
    expect(ev.find((e) => e.ref.id === generalId && e.type === 'encounter')?.title).toBe('General encounter');
    expect(
      ev
        .filter((e) => e.type === 'diagnosis')
        .map((e) => e.title)
        .sort(),
    ).toEqual(['Fixture concept', 'Synthetic psychology finding']);
    expect(res.body.data.hiddenCategories).toEqual([]);
  });

  test('cursor pages are disjoint and together equal the full list', async () => {
    const all = (await get(A.users.doctor, `${path()}?limit=100`)).body.data.events.map((e: { key: string }) => e.key);
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 50; i++) {
      const res = await get(A.users.doctor, `${path()}?limit=3${cursor ? `&cursor=${cursor}` : ''}`);
      seen.push(...res.body.data.events.map((e: { key: string }) => e.key));
      cursor = res.body.data.nextCursor;
      if (!cursor) break;
    }
    expect(seen).toEqual(all);
    expect((await get(A.users.doctor, `${path()}?cursor=not-a-cursor`)).status).toBe(400);
  });

  test('the patient sees signed encounters and photos marked for them — never drafts', async () => {
    const res = await get(A.users.patient, `${path()}?limit=100`);
    const ev = res.body.data.events as Array<{ type: string; ref: { id: string }; title: string }>;
    expect(ev.some((e) => e.ref.id === A.ids.encounter)).toBe(false);
    expect(ev.some((e) => e.type === 'clinical_image')).toBe(false);
    expect(ev.find((e) => e.ref.id === psychId && e.type === 'encounter')?.title).toBe('Psychology encounter');
    expect((await get(B.users.patient, path())).status).toBe(404);
    expect((await get(B.users.doctor, path())).status).not.toBe(200);
  });
});

describe('patient search', () => {
  const search = (who: Session, q: string) => get(who, `/api/v1/search?${new URLSearchParams({ q })}`);
  const ids = (res: request.Response) => res.body.data.map((r: { patientId: string }) => r.patientId);

  test('reception finds the patient by MRN, phone, appointment date, ICD-10 code and name', async () => {
    const patient = await db.su.patient.findUniqueOrThrow({ where: { id: A.ids.patient as string } });
    const reception = A.users.receptionist;
    for (const [q, matched] of [
      [patient.uniquePatientId, 'mrn'],
      ['98000 00000', 'phone'],
      ['2026-11-02', 'appointment_date'],
      ['Z00.0', 'diagnosis'],
      ['Synthetic Patient', 'name'],
      ['synth', 'name'],
    ] as const) {
      const res = await search(reception, q);
      expect(res.status, q).toBe(200);
      expect(res.body.data, q).toEqual([
        expect.objectContaining({ patientId: A.ids.patient, matchedOn: matched, phoneLast4: '0000' }),
      ]);
    }
    const ws = await get(reception, '/api/v1/search?workspace=PSYCHOLOGY');
    expect(ids(ws)).toEqual([A.ids.patient]);
    expect((await search(reception, 'Sy')).status).toBe(400);
    expect((await get(reception, '/api/v1/search')).status).toBe(400);
  });

  test("another hospital's staff find nothing; clinicians only with demographics consent", async () => {
    const patient = await db.su.patient.findUniqueOrThrow({ where: { id: A.ids.patient as string } });
    expect(ids(await search(B.users.receptionist, patient.uniquePatientId))).toEqual([]);
    await consent(A.users.doctor.userId, ['ENCOUNTERS']);
    expect(ids(await search(A.users.doctor, patient.uniquePatientId))).toEqual([]);
    await consent(A.users.doctor.userId, ['DEMOGRAPHICS']);
    expect(ids(await search(A.users.doctor, patient.uniquePatientId))).toEqual([A.ids.patient]);
    expect((await search(A.users.patient, 'Synthetic')).status).toBe(403);
  });

  test('every search writes one access-audit row with the result count', async () => {
    const before = await db.su.accessAudit.count({
      where: { actorUserId: A.users.receptionist.userId, resourceType: 'hospital' },
    });
    await search(A.users.receptionist, 'Synthetic Patient');
    const rows = await db.su.accessAudit.findMany({
      where: { actorUserId: A.users.receptionist.userId, resourceType: 'hospital' },
      orderBy: { occurredAt: 'desc' },
    });
    expect(rows.length).toBe(before + 1);
    expect(rows[0]).toMatchObject({ action: 'READ', decision: 'ALLOW', resultCount: 1 });
  });
});
