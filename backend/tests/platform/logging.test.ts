// Phase 12.1: nothing that identifies a person reaches a log line — not in fields at any depth
// (the brief's redact list, ABHA / Aadhaar under any key), not in message text, not in the
// request line (route templates, never the URL, query string, headers or body).
import { describe, expect, it } from 'vitest';
import { Writable } from 'node:stream';
import express from 'express';
import request from 'supertest';
import { createLogger, errorFields, scrubText, wrap } from '../../src/platform/log/logger.ts';
import { routeOf } from '../../src/platform/http/accessLog.ts';

function capture() {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk, _enc, done) {
      lines.push(String(chunk));
      done();
    },
  });
  return { log: wrap(createLogger(stream)), text: () => lines.join('') };
}

const PERSON = {
  name: 'Zebrawood Canary',
  fullName: 'Zebrawood Canary',
  email: 'canary.zebra@example.com',
  phone: '+91 98765 01234',
  address: '42 Canary Lane, Pune',
  pin: '482915',
  password: 'Correct-Horse-9',
  otp: '731942',
  token: 'tok_canary_secret',
  abhaNumber: '91-1234-5678-9012',
  abha_address: 'zebra.canary@abdm',
  aadhaarLast4: '0123',
  dob: '1980-02-01',
};
const SECRETS = Object.values(PERSON);

describe('log redaction', () => {
  it('scrubs the brief’s keys at any depth, ABHA / Aadhaar under any key, and the auth headers', () => {
    const { log, text } = capture();
    log.info('profile updated', {
      user: PERSON,
      nested: { deeper: { patient: { ...PERSON } } },
      list: [PERSON],
      req: { headers: { authorization: 'Bearer abc.def', cookie: '__Host-mv_sid=s3cr3t', 'x-csrf-token': 'csrf1' } },
    });
    const out = text();
    for (const s of [...SECRETS, 'Bearer abc.def', 's3cr3t', 'csrf1']) expect(out).not.toContain(s);
    expect(out).toContain('"msg":"profile updated"');
    expect(out).toContain('[redacted]');
  });

  it('masks identifiers quoted in message text and error messages', () => {
    const { log, text } = capture();
    log.warn(
      'reset failed for canary.zebra@example.com / 9876501234 / 2345 6789 0123 / 91-1234-5678-9012 / MV-ABCDEFGHJK / cmcanarypatient00000001ab',
    );
    const err = new Error(
      'Invalid `prisma.patient.findUnique()` invocation:\n  where: { phone: "+919876501234", fullName: "Zebrawood Canary" }',
    );
    log.error('lookup failed', { err: errorFields(err) });
    const out = text();
    for (const s of [
      'canary.zebra@example.com',
      '9876501234',
      '2345 6789 0123',
      '91-1234-5678-9012',
      'MV-ABCDEFGHJK',
      'cmcanarypatient00000001ab',
      'Zebrawood',
    ])
      expect(out).not.toContain(s);
    // Only the first line of an error message is kept: Prisma quotes arguments below it.
    expect(errorFields(err).message).toBe('Invalid `prisma.patient.findUnique()` invocation:');
    expect(errorFields(err)).toMatchObject({ type: 'Error' });
  });

  it('keeps what an operator needs: level, time, request id, error type and stack frames', () => {
    const { log, text } = capture();
    log.error('unhandled error', {
      requestId: '0190e2b0-0000-7000-8000-000000000001',
      err: errorFields(new TypeError('boom')),
    });
    const line = JSON.parse(text().trim().split('\n')[0] ?? '{}');
    expect(line).toMatchObject({
      level: 'error',
      msg: 'unhandled error',
      err: { type: 'TypeError', message: 'boom' },
    });
    expect(typeof line.time).toBe('string');
    // The request id is kept for correlation (a UUID, not a person's identifier).
    expect(line.requestId).toBe('0190e2b0-0000-7000-8000-000000000001');
    expect(line.err.stack.length).toBeGreaterThan(0);
  });

  it('scrubText leaves ordinary clinical text alone', () => {
    expect(scrubText('HbA1c 7.2 %, BP 150/95, metformin 500 mg twice daily')).toBe(
      'HbA1c 7.2 %, BP 150/95, metformin 500 mg twice daily',
    );
  });
});

describe('request line', () => {
  it('logs the route template, never the URL, query string or body', async () => {
    const seen: string[] = [];
    const app = express();
    app.use(express.json());
    app.get('/api/v1/patients/:patientId/records/:recordId', (req, res) => {
      seen.push(routeOf(req));
      res.json({ ok: true });
    });
    await request(app).get('/api/v1/patients/cmcanarypatient00000001ab/records/42?q=Zebrawood&phone=9876501234');
    expect(seen).toEqual(['/api/v1/patients/:patientId/records/:recordId']);
  });

  it('before routing (or with no route), identifier segments are replaced', () => {
    const req = {
      originalUrl: '/api/v1/patients/cmcanarypatient00000001ab/files/0190e2b0-0000-7000-8000-000000000001?x=1',
    };
    expect(routeOf(req as never)).toBe('/api/v1/patients/:id/files/:id');
  });
});
