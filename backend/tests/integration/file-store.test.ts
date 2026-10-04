// Gate 6 (brief §6 Phase 6): the encrypted file store end to end against a real
// PostgreSQL. ClamAV is a protocol-faithful stand-in clamd (INSTREAM over TCP) so the
// "infected" and "scanner down" paths are deterministic; the live stack's real ClamAV
// is exercised separately (docs/validation/reports/phase6-gate.md).
//   round trip byte-identical (1 and 3 chunks) · EICAR refused · JPEG GPS EXIF stripped ·
//   unauthorised download 403 + audited · scanner down → clear 503 · no plaintext in a
//   pg_dump · lab report and clinical photo flows · erasure requests · chunks append-only
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createRequire } from 'node:module';
import { createServer, type Server } from 'node:net';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { randomBytes, randomUUID } from 'node:crypto';
import request from 'supertest';
import sharp from 'sharp';
import { startTestDb, type TestDb } from './helpers/db.ts';
import { buildTenant, type Session, type Tenant } from './helpers/world.ts';
import { grantConsent } from '../../src/platform/consent/grants.ts';

const require = createRequire(import.meta.url);
process.env.MV_KEK = randomBytes(32).toString('base64');

const EICAR = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';

// ── stand-in clamd ────────────────────────────────────────────────────────────
let clamd: Server;
let clamdUp = true;
function startClamd(): Promise<number> {
  clamd = createServer((socket) => {
    if (!clamdUp) return socket.destroy();
    let buf = Buffer.alloc(0);
    socket.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      const head = 'zINSTREAM\0'.length;
      if (buf.length < head) return;
      // Walk the length-prefixed chunks; reply after the zero-length terminator.
      let at = head;
      const parts: Buffer[] = [];
      while (buf.length >= at + 4) {
        const len = buf.readUInt32BE(at);
        if (len === 0) {
          const body = Buffer.concat(parts).toString('latin1');
          socket.end(body.includes(EICAR) ? 'stream: Eicar-Test-Signature FOUND\0' : 'stream: OK\0');
          return;
        }
        if (buf.length < at + 4 + len) return;
        parts.push(buf.subarray(at + 4, at + 4 + len));
        at += 4 + len;
      }
    });
  });
  return new Promise((resolve) =>
    clamd.listen(0, '127.0.0.1', () => resolve((clamd.address() as { port: number }).port)),
  );
}

let db: TestDb;
let A: Tenant;
let B: Tenant;
let app: unknown;

const as = (who: Session, method: 'get' | 'post' | 'put', path: string) => {
  const agent = request(app as never);
  return agent[method](path).set('Cookie', who.cookie).set('X-CSRF-Token', who.csrf);
};

/** A small but valid-looking PDF; `pad` adds bytes to cross chunk boundaries. */
const pdf = (text: string, pad = 0) =>
  Buffer.concat([
    Buffer.from(`%PDF-1.4\n1 0 obj << /Title (${text}) >> endobj\n`),
    randomBytes(pad),
    Buffer.from('\n%%EOF\n'),
  ]);

beforeAll(async () => {
  const port = await startClamd();
  process.env.CLAMAV_HOST = '127.0.0.1';
  process.env.CLAMAV_PORT = String(port);
  process.env.CLAMAV_TIMEOUT_MS = '3000';
  db = await startTestDb();
  process.env.DATABASE_URL = db.urlFor('mv_app');
  A = await buildTenant(db.su, 'A');
  B = await buildTenant(db.su, 'B');
  app = require('../../src/app.js');
}, 300_000);

afterAll(async () => {
  clamd?.close();
  await db?.stop();
});

beforeEach(async () => {
  clamdUp = true;
  const { resetBreakers } = await import('../../src/platform/outbound/breaker.ts');
  resetBreakers();
});

describe('upload → download (records vault)', () => {
  test('a PDF comes back byte-identical, with safe headers, audited as DOWNLOAD; no plaintext in a pg_dump', async () => {
    const canary = `CANARY-${randomUUID()}`;
    const original = pdf(canary);
    const up = await as(A.users.patient, 'post', '/api/v1/records')
      .field('title', 'Discharge summary')
      .field('category', 'report')
      .attach('file', original, { filename: 'Discharge "summary"/../x.pdf', contentType: 'text/plain' });
    expect(up.status).toBe(201);
    expect(up.body.data).toMatchObject({
      source: 'PATIENT_UPLOAD',
      mimeType: 'application/pdf',
      sizeBytes: original.length,
    });

    const down = await as(A.users.patient, 'get', `/api/v1/records/${up.body.data.id}/file`)
      .buffer(true)
      .parse((res, cb) => {
        const parts: Buffer[] = [];
        res.on('data', (c: Buffer) => parts.push(c));
        res.on('end', () => cb(null, Buffer.concat(parts)));
      });
    expect(down.status).toBe(200);
    expect(Buffer.compare(down.body as Buffer, original)).toBe(0);
    expect(down.headers['content-type']).toBe('application/pdf');
    expect(down.headers['cache-control']).toBe('no-store');
    expect(down.headers['x-content-type-options']).toBe('nosniff');
    expect(down.headers['content-disposition']).toMatch(/^attachment; filename="x\.pdf"/);
    expect(down.headers.etag).toBeUndefined();

    const doc = await db.su.clinicalDocument.findUniqueOrThrow({
      where: { id: up.body.data.id },
      include: { file: true },
    });
    expect(doc.file.chunkCount).toBe(1);
    expect(
      await db.su.accessAudit.count({
        where: { resourceType: 'clinical_document', resourceId: doc.id, action: 'DOWNLOAD', decision: 'ALLOW' },
      }),
    ).toBe(1);

    const dump = await db.container.exec(['pg_dump', '-U', 'medivault', '-d', 'medivault', '--data-only']);
    expect(dump.exitCode).toBe(0);
    expect(dump.output.length).toBeGreaterThan(1000);
    expect(dump.output).not.toContain(canary);
    expect(dump.output).not.toContain(Buffer.from(canary).toString('hex'));
  });

  test('a 2.5 MiB PDF is stored in three chunks and returned intact', async () => {
    const original = pdf('multi-chunk', Math.floor(2.5 * 1024 * 1024));
    const up = await as(A.users.patient, 'post', '/api/v1/records').attach('file', original, 'big.pdf');
    expect(up.status).toBe(201);
    const doc = await db.su.clinicalDocument.findUniqueOrThrow({
      where: { id: up.body.data.id },
      include: { file: true },
    });
    expect(doc.file.chunkCount).toBe(3);
    const down = await as(A.users.patient, 'get', `/api/v1/records/${doc.id}/file`)
      .buffer(true)
      .parse((res, cb) => {
        const parts: Buffer[] = [];
        res.on('data', (c: Buffer) => parts.push(c));
        res.on('end', () => cb(null, Buffer.concat(parts)));
      });
    expect(Buffer.compare(down.body as Buffer, original)).toBe(0);
  });

  test('refused uploads store nothing: EICAR, wrong type, DICOM, scanner down', async () => {
    const before = await db.su.fileObject.count();
    const infected = await as(A.users.patient, 'post', '/api/v1/records').attach('file', pdf(EICAR), 'scan.pdf');
    expect(infected.status).toBe(422);
    expect(infected.body.error.code).toBe('FILE_REJECTED');

    const text = await as(A.users.patient, 'post', '/api/v1/records').attach('file', Buffer.from(EICAR), {
      filename: 'eicar.pdf',
      contentType: 'application/pdf',
    });
    expect(text.status).toBe(415);
    expect(text.body.error.code).toBe('UNSUPPORTED_FILE_TYPE');

    const dicom = Buffer.concat([Buffer.alloc(128), Buffer.from('DICM'), randomBytes(64)]);
    const d = await as(A.users.patient, 'post', '/api/v1/records').attach('file', dicom, 'ct.dcm');
    expect(d.status).toBe(415);
    expect(d.body.error.message).toMatch(/DICOM/);

    clamdUp = false;
    const down = await as(A.users.patient, 'post', '/api/v1/records').attach('file', pdf('ok'), 'ok.pdf');
    expect(down.status).toBe(503);
    expect(down.body.error.code).toBe('SCANNER_UNAVAILABLE');
    expect(down.body.error.message).toMatch(/virus/);

    expect(await db.su.fileObject.count()).toBe(before);
  });

  test('a clinician without DOCUMENTS consent is refused (403, audited); another tenant gets 404', async () => {
    const up = await as(A.users.patient, 'post', '/api/v1/records').attach('file', pdf('consent check'), 'c.pdf');
    const id = up.body.data.id as string;
    const refused = await as(A.users.doctor, 'get', `/api/v1/records/${id}/file`);
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe('CONSENT_REQUIRED');
    expect(
      await db.su.accessAudit.count({
        where: {
          resourceType: 'clinical_document',
          resourceId: id,
          decision: 'DENY',
          actorUserId: A.users.doctor.userId,
        },
      }),
    ).toBe(1);
    expect((await as(B.users.patient, 'get', `/api/v1/records/${id}/file`)).status).toBe(404);

    await grantConsent(db.su, {
      patientId: A.ids.patient as string,
      granteeUserId: A.users.doctor.userId,
      categories: ['DOCUMENTS'],
      actorUserId: A.ids.patientUser as string,
    });
    expect((await as(A.users.doctor, 'get', `/api/v1/records/${id}/file`)).status).toBe(200);
    const list = await as(A.users.doctor, 'get', `/api/v1/records/patient/${A.ids.patient}`);
    expect(list.body.data.map((d: { id: string }) => d.id)).toContain(id);
  });

  test('stored chunks are append-only', async () => {
    const chunk = await db.su.fileChunk.findFirstOrThrow();
    await expect(
      db.su
        .$executeRaw`UPDATE file_chunks SET "data" = '\\x00' WHERE "fileId" = ${chunk.fileId}::uuid AND "chunkNo" = 0`,
    ).rejects.toThrow(/append-only/);
  });
});

describe('clinical photographs', () => {
  test('GPS EXIF is stripped, a ≤ 512 px thumbnail is made, and patients see only photos shown to them', async () => {
    const withGps = await sharp({ create: { width: 1600, height: 1200, channels: 3, background: '#c08060' } })
      .jpeg()
      .withExif({
        IFD0: { Make: 'SyntheticCam' },
        IFD3: {
          GPSLatitudeRef: 'N',
          GPSLatitude: '28/1 36/1 0/1',
          GPSLongitudeRef: 'E',
          GPSLongitude: '77/1 12/1 0/1',
        },
      })
      .toBuffer();
    expect((await sharp(withGps).metadata()).exif?.length).toBeGreaterThan(0);

    const doctor = A.users.doctor;
    const upload = (show: string) =>
      as(doctor, 'post', `/api/v1/clinical-images/appointments/${A.ids.appointment}`)
        .field('region', 'Left forearm')
        .field('laterality', 'LEFT')
        .field('imageType', 'CLOSE_UP')
        .field('showToPatient', show)
        .attach('file', withGps, 'IMG_0001.jpg');

    expect((await upload('true')).body.error.code).toBe('CONSENT_REQUIRED');
    await grantConsent(db.su, {
      patientId: A.ids.patient as string,
      granteeUserId: doctor.userId,
      categories: ['CLINICAL_PHOTOS'],
      actorUserId: A.ids.patientUser as string,
    });
    const shown = await upload('true');
    expect(shown.status).toBe(201);
    const hidden = await upload('false');
    expect(hidden.status).toBe(201);

    const bin = (r: request.Test) =>
      r.buffer(true).parse((res, cb) => {
        const parts: Buffer[] = [];
        res.on('data', (c: Buffer) => parts.push(c));
        res.on('end', () => cb(null, Buffer.concat(parts)));
      });
    const original = await bin(as(doctor, 'get', `/api/v1/clinical-images/${shown.body.data.id}/file`));
    expect(original.status).toBe(200);
    const meta = await sharp(original.body as Buffer).metadata();
    expect(meta.exif).toBeUndefined();
    expect(meta.width).toBe(1600);
    expect((original.body as Buffer).includes(Buffer.from('SyntheticCam'))).toBe(false);
    const thumb = await bin(as(doctor, 'get', `/api/v1/clinical-images/${shown.body.data.id}/file?variant=thumbnail`));
    expect(Math.max((await sharp(thumb.body as Buffer).metadata()).width ?? 0, 512)).toBe(512);

    const mine = await as(A.users.patient, 'get', `/api/v1/clinical-images/patient/${A.ids.patient}`);
    const ids = mine.body.data.map((i: { id: string }) => i.id);
    expect(ids).toContain(shown.body.data.id);
    expect(ids).not.toContain(hidden.body.data.id);
    expect((await as(A.users.patient, 'get', `/api/v1/clinical-images/${hidden.body.data.id}/file`)).status).toBe(404);
    expect((await as(A.users.patient, 'get', `/api/v1/clinical-images/${shown.body.data.id}/file`)).status).toBe(200);
    // A PDF is not a photograph.
    const notPhoto = await as(doctor, 'post', `/api/v1/clinical-images/appointments/${A.ids.appointment}`)
      .field('region', 'Chest')
      .field('laterality', 'MIDLINE')
      .field('imageType', 'OVERVIEW')
      .attach('file', pdf('x'), 'x.pdf');
    expect(notPhoto.status).toBe(415);
  });
});

describe('lab report files', () => {
  test('lab staff attach one report to a completed order; the care team downloads it, other tenants cannot', async () => {
    // Care-team consent: the patient's hospital may handle LAB data.
    await grantConsent(db.su, {
      patientId: A.ids.patient as string,
      granteeHospitalId: A.hospitalId,
      categories: ['LAB'],
      actorUserId: A.ids.patientUser as string,
    });
    const order = await db.su.labOrder.create({
      data: {
        id: `LAB-FS-${randomUUID().slice(0, 6)}`,
        patientId: A.ids.patient as string,
        doctorId: A.ids.doctor as string,
        hospitalId: A.hospitalId,
        tests: [],
        status: 'processing',
      },
    });
    const attach = () =>
      as(A.users.lab_technician, 'post', `/api/v1/lab/orders/${order.id}/report`)
        .field('testName', 'Complete blood count')
        .field('reportDate', '2026-10-01')
        .attach('file', pdf('CBC report'), 'cbc.pdf');
    expect((await attach()).body.error.code).toBe('STATUS_CHANGED');
    await db.su.labOrder.update({ where: { id: order.id }, data: { status: 'completed' } });
    const ok = await attach();
    expect(ok.status).toBe(201);
    expect(ok.body.data).toMatchObject({ hasFile: true, legacyDocumentUnavailable: false, reportDate: '2026-10-01' });
    expect((await attach()).body.error.message).toMatch(/already attached/);
    expect((await db.su.labOrder.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('report_uploaded');

    const reportId = ok.body.data.id as string;
    expect((await as(A.users.doctor, 'get', `/api/v1/lab/reports/${reportId}/file`)).status).toBe(200);
    expect((await as(B.users.doctor, 'get', `/api/v1/lab/reports/${reportId}/file`)).status).toBe(404);
    // The report also appears in the patient's documents.
    const mine = await as(A.users.patient, 'get', '/api/v1/records');
    expect(mine.body.data.some((d: { source: string; title: string }) => d.source === 'LAB_REPORT')).toBe(true);
  });
});

describe('erasure requests (6.4)', () => {
  test('the patient asks, the hospital admin decides against retention, the patient is told; nothing is deleted', async () => {
    const ask = await as(A.users.patient, 'post', '/api/v1/erasure-requests').send({
      hospitalId: A.hospitalId,
      scope: 'All photographs taken at this hospital',
      reason: 'I no longer want them kept',
    });
    expect(ask.status).toBe(201);
    const id = ask.body.data.id as string;
    expect(
      (
        await as(A.users.patient, 'post', '/api/v1/erasure-requests').send({
          hospitalId: A.hospitalId,
          scope: 'Something else entirely',
          reason: 'Second request while one is open',
        })
      ).body.error.code,
    ).toBe('REQUEST_OPEN');

    const admin = A.users.hospital_admin;
    const list = await as(admin, 'get', '/api/v1/erasure-requests?status=SUBMITTED');
    expect(list.body.data.map((r: { id: string }) => r.id)).toContain(id);
    expect(
      (
        await as(B.users.hospital_admin, 'post', `/api/v1/erasure-requests/${id}/decision`).send({
          decision: 'ACCEPTED',
          outcome: 'Not my hospital at all',
        })
      ).status,
    ).toBe(404);

    const noBasis = await as(admin, 'post', `/api/v1/erasure-requests/${id}/decision`).send({
      decision: 'REJECTED',
      outcome: 'Clinical photographs are part of the medical record',
    });
    expect(noBasis.status).toBe(400);
    const decided = await as(admin, 'post', `/api/v1/erasure-requests/${id}/decision`).send({
      decision: 'REJECTED',
      outcome: 'Clinical photographs are part of the medical record',
      retentionBasis: 'Hospital medical-record retention policy (records kept for the legal minimum period)',
    });
    expect(decided.status).toBe(200);
    expect(decided.body.data.status).toBe('REJECTED');
    expect(
      (
        await as(admin, 'post', `/api/v1/erasure-requests/${id}/decision`).send({
          decision: 'ACCEPTED',
          outcome: 'Changing my mind later on',
        })
      ).body.error.code,
    ).toBe('STATUS_CHANGED');
    expect((await as(A.users.patient, 'post', `/api/v1/erasure-requests/${id}/withdraw`)).body.error.code).toBe(
      'STATUS_CHANGED',
    );
    expect(await db.su.adminAudit.count({ where: { targetId: id, action: 'erasure.decide' } })).toBe(1);
    expect(
      await db.su.outboxEvent.count({
        where: { topic: 'notification', payload: { path: ['metadata', 'erasureRequestId'], equals: id } },
      }),
    ).toBe(1);
    expect(
      await db.su.clinicalImage.count({ where: { patientId: A.ids.patient as string, deletedAt: null } }),
    ).toBeGreaterThan(0);
  });
});

describe('key rotation (§3.6)', () => {
  test('keys:rotate re-wraps every data key under the new KEK; files still open, the old key is no longer needed', async () => {
    const up = await as(A.users.patient, 'post', '/api/v1/records').attach('file', pdf('before rotation'), 'r.pdf');
    expect(up.status).toBe(201);
    const oldKey = process.env.MV_KEK as string;
    const newKey = randomBytes(32).toString('base64');
    const out = execFileSync(process.execPath, ['scripts/keys-rotate.mts'], {
      cwd: fileURLToPath(new URL('../../', import.meta.url)),
      env: {
        ...process.env,
        MIGRATION_DATABASE_URL: db.superUrl,
        MV_KEK: newKey,
        MV_KEK_ID: 'kek-2',
        MV_KEK_PREVIOUS: oldKey,
        MV_KEK_PREVIOUS_ID: 'kek-1',
      },
      encoding: 'utf8',
    });
    expect(out).toMatch(/file data keys: [1-9]/);
    expect(await db.su.fileObject.count({ where: { kekId: 'kek-1' } })).toBe(0);
    // This process now runs on the new key only.
    Object.assign(process.env, { MV_KEK: newKey, MV_KEK_ID: 'kek-2' });
    const down = await as(A.users.patient, 'get', `/api/v1/records/${up.body.data.id}/file`);
    expect(down.status).toBe(200);
  });
});
