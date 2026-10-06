// Phase 9.5: generated documents. Signing an encounter and issuing a prescription queue a
// render in the same transaction; the worker's outbox drain renders the PDF, stores it
// encrypted and records a GENERATED clinical document; the patient lists and downloads it;
// redelivery never makes a second document; an amendment makes a new one and keeps the old.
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
let worker: PrismaClient;
let drain: (db: PrismaClient) => Promise<{ delivered: number; failed: number }>;

const as = (who: Session, method: 'get' | 'post' | 'put', path: string) => {
  const agent = request(app as never);
  return agent[method](path)
    .set('Cookie', who.cookie)
    .set('X-CSRF-Token', who.csrf)
    .set('Idempotency-Key', randomUUID());
};
const dx = {
  rank: 'PRIMARY',
  certainty: 'CONFIRMED',
  display: 'Viral fever (working diagnosis)',
  uncodedReason: 'Terminology not imported in the test database',
};

beforeAll(async () => {
  db = await startTestDb();
  process.env.DATABASE_URL = db.urlFor('mv_app');
  A = await buildTenant(db.su, 'A');
  await db.su.patientAllergy.updateMany({
    where: { patientId: A.ids.patient as string },
    data: { active: false, inactivatedBy: 'fixture', inactivatedAt: new Date(), inactivatedReason: 'fixture reset' },
  });
  await db.su.patient.update({
    where: { id: A.ids.patient as string },
    data: { dob: new Date('1986-04-01'), gender: 'female' },
  });
  app = require('../../src/app.js');
  worker = (require('../../src/config/prisma.js') as { $unscoped: PrismaClient }).$unscoped;
  ({ drainOutbox: drain } = await import('../../src/platform/outbox/drain.ts'));
  // Earlier fixture events (none expected) are out of scope.
  await db.su.outboxEvent.updateMany({ where: { processedAt: null }, data: { processedAt: new Date() } });
}, 300_000);

afterAll(async () => {
  await db?.stop();
});

describe('generated documents', () => {
  let encounterId = '';
  let rxId = '';

  test('signing and issuing queue renders in the same transaction', async () => {
    const appt = await db.su.appointment.create({
      data: {
        patientId: A.ids.patient as string,
        doctorId: A.ids.doctor as string,
        hospitalId: A.hospitalId,
        startsAt: new Date('2026-11-06T04:00:00Z'),
        endsAt: new Date('2026-11-06T04:30:00Z'),
        status: 'confirmed',
      },
    });
    await grantConsent(db.su, {
      patientId: A.ids.patient as string,
      granteeUserId: A.users.doctor.userId,
      sourceAppointmentId: appt.id,
      actorUserId: A.ids.patientUser as string,
    });
    const doctor = A.users.doctor;
    const open = await as(doctor, 'post', '/api/v1/encounters').send({ appointmentId: appt.id });
    encounterId = open.body.data.id;
    const path = `/api/v1/encounters/${encounterId}`;
    const saved = await as(doctor, 'put', `${path}/draft`).send({
      version: open.body.data.version,
      values: {
        'core.complaint': 'Fever for two days',
        'vitals.weight': 58,
        'vitals.height': 160,
        'vitals.temperature': 38.4,
        'core.diagnoses': [dx],
        'core.plan': 'Paracetamol, fluids, review if worse',
      },
    });
    await as(doctor, 'post', `${path}/allergy-review`).send({ outcome: 'NO_KNOWN_ALLERGIES' });
    await as(doctor, 'post', `${path}/medication-review`).send({});
    const draft = await as(doctor, 'post', '/api/v1/prescriptions/drafts').send({
      encounterId,
      items: [
        {
          drugText: 'Paracetamol',
          strength: '650 mg',
          form: 'tablet',
          dose: 650,
          doseUnit: 'mg',
          timesPerDay: 3,
          durationDays: 3,
          timing: 'after food',
        },
      ],
    });
    rxId = draft.body.data.prescription.id;
    const issued = await as(doctor, 'post', `/api/v1/prescriptions/${rxId}/issue`).send({
      version: draft.body.data.prescription.version,
    });
    expect(issued.status).toBe(200);
    const enc = await as(doctor, 'get', path);
    const signed = await as(doctor, 'post', `${path}/sign`).send({ version: enc.body.data.version });
    expect(signed.status).toBe(200);
    expect(saved.status).toBe(200);

    const events = await db.su.outboxEvent.findMany({
      where: { topic: 'document.render', processedAt: null },
      orderBy: { createdAt: 'asc' },
    });
    expect(events.map((e) => e.payload)).toEqual([
      { kind: 'GENERAL_RX', sourceId: rxId, sourceVersion: 2 },
      { kind: 'ENCOUNTER_SUMMARY', sourceId: encounterId, sourceVersion: 1 },
    ]);
  });

  test('the worker renders, encrypts and records them; the patient lists and downloads them', async () => {
    // The prescription's patient notification cannot be sent here (no providers in tests).
    await db.su.outboxEvent.updateMany({
      where: { topic: { not: 'document.render' }, processedAt: null },
      data: { processedAt: new Date() },
    });
    expect(await drain(worker)).toEqual({ delivered: 2, failed: 0 });
    const docs = await db.su.clinicalDocument.findMany({
      where: { source: 'GENERATED' },
      include: { file: true },
      orderBy: { generatedKind: 'asc' },
    });
    expect(docs.map((d) => [d.generatedKind, d.sourceType, d.sourceId, d.sourceVersion, d.category])).toEqual([
      ['ENCOUNTER_SUMMARY', 'encounter', encounterId, 1, 'other'],
      ['GENERAL_RX', 'prescription', rxId, 2, 'prescription'],
    ]);
    for (const d of docs) {
      expect(d.renderHash).toMatch(/^[0-9a-f]{64}$/);
      expect(d.file).toMatchObject({ mimeType: 'application/pdf', scanStatus: 'CLEAN', patientId: A.ids.patient });
      // Stored encrypted: the chunk bytes are not the PDF.
      const chunk = await db.su.fileChunk.findFirstOrThrow({ where: { fileId: d.fileId, chunkNo: 0 } });
      expect(Buffer.from(chunk.data).subarray(0, 5).toString('latin1')).not.toBe('%PDF-');
    }

    const mine = await as(A.users.patient, 'get', '/api/v1/records');
    const listed = mine.body.data.filter((d: { source: string }) => d.source === 'GENERATED');
    // Encounter summaries are dated so a patient's list tells encounters apart.
    expect(listed.map((d: { title: string }) => d.title).sort()).toEqual([
      expect.stringMatching(/^Encounter summary, \d{2} [A-Z][a-z]{2} \d{4} \(v1\)$/),
      `Prescription ${rxId}`,
    ]);
    const file = await as(A.users.patient, 'get', `/api/v1/records/${docs[1]?.id}/file`)
      .buffer(true)
      .parse((res, cb) => {
        const parts: Buffer[] = [];
        res.on('data', (c: Buffer) => parts.push(c));
        res.on('end', () => cb(null, Buffer.concat(parts)));
      });
    expect(file.status).toBe(200);
    expect((file.body as Buffer).subarray(0, 5).toString('latin1')).toBe('%PDF-');
    expect(file.headers['content-type']).toBe('application/pdf');
  });

  test('a redelivered event does not make a second document', async () => {
    await db.su.outboxEvent.updateMany({
      where: { topic: 'document.render' },
      data: { processedAt: null, availableAt: new Date(Date.now() - 1000) },
    });
    expect(await drain(worker)).toEqual({ delivered: 2, failed: 0 });
    expect(await db.su.clinicalDocument.count({ where: { source: 'GENERATED' } })).toBe(2);
  });

  test('an amendment renders version 2 and keeps version 1', async () => {
    const doctor = A.users.doctor;
    const path = `/api/v1/encounters/${encounterId}`;
    const enc = (await as(doctor, 'get', path)).body.data;
    const saved = await as(doctor, 'put', `${path}/draft`).send({
      version: enc.version,
      values: { ...enc.values, 'core.plan': 'Paracetamol, fluids; CBC if fever persists beyond 3 days' },
    });
    const amend = await as(doctor, 'post', `${path}/amend`).send({
      version: saved.body.data.version,
      reason: 'Investigation plan added after review',
    });
    expect(amend.status).toBe(200);
    expect(await drain(worker)).toEqual({ delivered: 1, failed: 0 });
    const summaries = await db.su.clinicalDocument.findMany({
      where: { generatedKind: 'ENCOUNTER_SUMMARY' },
      orderBy: { sourceVersion: 'asc' },
    });
    expect(summaries.map((d) => [d.sourceVersion, d.title.replace(/, .* \(/, ' ('), d.deletedAt])).toEqual([
      [1, 'Encounter summary (v1)', null],
      [2, 'Encounter summary (v2)', null],
    ]);
    expect(summaries[0]?.renderHash).not.toBe(summaries[1]?.renderHash);
  });
});
