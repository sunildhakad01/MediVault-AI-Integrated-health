// V12 (brief §0.2): no PHI in logs. Requests carry seeded canary identifiers in the body, the
// query string, the path and an internal error message (as Prisma quotes arguments); everything
// the API writes to stdout / stderr while answering them is captured and searched for the canaries.
// Prisma is mocked (no database).
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { createRequire } from 'node:module';
import { installSessionStore } from './helpers/sessions.mjs';

const require = createRequire(import.meta.url);
const { mockModule, load } = require('./helpers/cjsMock.cjs');

const CANARY = {
  name: 'Zebrawood Quillon',
  email: 'canary.zebra@example.com',
  phone: '9876501234',
  aadhaar: '2345 6789 0123',
  abha: '91-1234-5678-9012',
  mrn: 'MV-ZQCANARY01',
  patientId: 'cmcanarypatient00000001ab',
  pin: '482915',
  password: 'Canary-Pass-9917',
};

const mockPrisma = {
  user: { findFirst: vi.fn(), findMany: vi.fn(async () => []) },
  hospitalMembership: { findMany: vi.fn(async () => []) },
  systemConfig: { findUnique: vi.fn(async () => ({})) },
  otpLog: { count: vi.fn(async () => 0), create: vi.fn() },
};
mockModule('src/config/prisma', mockPrisma);
installSessionStore(vi, mockPrisma);
process.env.EMAIL_HOST = 'smtp.test.invalid';

const request = require('supertest');
const express = require('express');
const app = load('src/app');
const { accessLog, recordRoute } = load('src/platform/http/accessLog.ts');
const { errorHandler, requestId } = load('src/platform/http/errors.ts');

// The real request log and error handler around a route that fails with identifiers in its
// message: the e-mail and phone on the first line (logged, masked), the name below it (dropped with
// the rest of the message — names have no pattern to mask), as Prisma's errors quote values.
const failing = express();
failing.use(requestId);
failing.use(accessLog);
const router = express.Router();
router.get('/:patientId', (req, res) => {
  recordRoute(req, res); // as the policy wrapper does for every API route
  throw new Error(
    `Unique constraint failed for ${CANARY.email} / +91 ${CANARY.phone}:\n  where: { contactName: "${CANARY.name}" }`,
  );
});
failing.use('/api/v1/canary', router);
failing.use(errorHandler);

// pino writes to file descriptors 1 / 2 through sonic-boom (fs.write / fs.writeSync), not through
// process.stdout.write: capture at the file-system call, plus the streams for anything else.
const fs = require('node:fs');
let captured = '';
const restore = [];
const text = (data) => (typeof data === 'string' ? data : Buffer.isBuffer(data) ? data.toString('utf8') : String(data));
beforeAll(() => {
  for (const name of ['write', 'writeSync']) {
    const original = fs[name];
    restore.push(() => (fs[name] = original));
    fs[name] = (fd, data, ...rest) => {
      if (fd === 1 || fd === 2) captured += text(data);
      return original.call(fs, fd, data, ...rest);
    };
  }
  for (const stream of [process.stdout, process.stderr]) {
    const original = stream.write.bind(stream);
    restore.push(() => (stream.write = original));
    stream.write = (chunk, ...rest) => {
      captured += text(chunk);
      return original(chunk, ...rest);
    };
  }
});
afterAll(() => {
  for (const r of restore) r();
});

describe('V12: no PHI in logs', () => {
  test('canary identifiers in bodies, query strings, paths and error messages never reach a log line', async () => {
    await request(app).post('/api/v1/auth/login').send({ identifier: CANARY.email, secret: CANARY.password });
    await request(app)
      .post('/api/v1/auth/login')
      .send({ identifier: `+91${CANARY.phone}`, secret: CANARY.pin });
    await request(app)
      .post('/api/v1/auth/register/initiate')
      .send({ contactMethod: 'email', contactValue: CANARY.email });
    await request(app).get(
      `/api/v1/patients/${CANARY.patientId}?phone=${CANARY.phone}&name=${encodeURIComponent(CANARY.name)}`,
    );
    await request(app).get(
      `/api/v1/records/${CANARY.mrn}?aadhaar=${encodeURIComponent(CANARY.aadhaar)}&abha=${CANARY.abha}`,
    );
    const failed = await request(failing).get(`/api/v1/canary/${CANARY.patientId}?phone=${CANARY.phone}`);
    expect(failed.status).toBe(500); // the error path really ran
    await new Promise((r) => setTimeout(r, 200)); // let pino flush

    const lines = captured.split('\n');
    expect(lines.some((l) => l.includes('"msg":"request"'))).toBe(true);
    const errorLine = lines.find((l) => l.includes('"msg":"unhandled error"') && l.includes('/api/v1/canary'));
    expect(errorLine).toBeDefined();
    expect(errorLine).toContain('[email]'); // the message's first line was logged, the e-mail masked
    // The error line keeps the full route template (the router prefix survives next(err)).
    expect(errorLine).toContain('"route":"/api/v1/canary/:patientId"');

    const leaked = Object.entries(CANARY).filter(([, v]) => captured.includes(v));
    expect(leaked).toEqual([]);
    expect(captured).not.toMatch(/Zebrawood/i);
  });
});
