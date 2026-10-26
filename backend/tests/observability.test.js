// Phase 12.2, 12.5, 12.6: request size limits per path; metrics labelled by route template (never
// an id); the metrics port serves /metrics only; prescription-gate outcomes counted; spans leave
// without URLs. Prisma is mocked (no database).
import { describe, expect, test, vi } from 'vitest';
import { createRequire } from 'node:module';
import { request as httpGet } from 'node:http';
import { installSessionStore } from './helpers/sessions.mjs';

const require = createRequire(import.meta.url);
const { mockModule, load } = require('./helpers/cjsMock.cjs');

const mockPrisma = {
  user: { findFirst: vi.fn(), findMany: vi.fn(async () => []) },
  hospitalMembership: { findMany: vi.fn(async () => []) },
  systemConfig: { findUnique: vi.fn(async () => ({})) },
};
mockModule('src/config/prisma', mockPrisma);
installSessionStore(vi, mockPrisma);

const request = require('supertest');
const app = load('src/app');
const metrics = load('src/platform/metrics.ts');
const { requireOverrides } = load('src/modules/prescriptions/engine.ts');
const { SanitizingExporter, sanitizeAttributes } = load('src/platform/tracing.ts');

const body = (bytes) => ({ query: 'x'.repeat(bytes) });

describe('request size limits per path (12.6)', () => {
  test('1 MiB for ordinary JSON; larger bodies only where a document or image travels in JSON', async () => {
    const big = body(1.5 * 1024 * 1024);
    const ordinary = await request(app).post('/api/v1/auth/login').send(big);
    expect(ordinary.status).toBe(413);
    expect(ordinary.body.error.code).toBe('PAYLOAD_TOO_LARGE');
    // The AI question (attached document) and a prescription (handwritten image) are not refused for size …
    expect((await request(app).post('/api/v1/ai/query').send(big)).status).not.toBe(413);
    expect((await request(app).post('/api/v1/prescriptions').send(big)).status).not.toBe(413);
    // … within their own limits.
    expect(
      (
        await request(app)
          .post('/api/v1/ai/query')
          .send(body(13 * 1024 * 1024))
      ).status,
    ).toBe(413);
    expect(
      (
        await request(app)
          .post('/api/v1/prescriptions')
          .send(body(9 * 1024 * 1024))
      ).status,
    ).toBe(413);
  }, 60_000);
});

describe('metrics (12.2)', () => {
  test('requests are counted by route template; unknown paths as "unmatched"; no id in any label', async () => {
    await request(app).get('/api/v1/auth/me');
    await request(app).get('/api/v1/nothing-here/cmcanarypatient00000001ab');
    const text = await metrics.registry.metrics();
    expect(text).toMatch(/mv_http_requests_total\{method="GET",route="\/api\/v1\/auth\/me",status="\d{3}"\} \d+/);
    expect(text).toMatch(/mv_http_requests_total\{method="GET",route="unmatched",status="404"\} \d+/);
    expect(text).not.toContain('cmcanarypatient');
    expect(text).toContain('mv_http_request_duration_seconds_bucket');
  });

  test('a failing request keeps its full route template (the router prefix survives next(err))', async () => {
    const res = await request(app).get('/api/v1/hospitals');
    expect(res.status).toBeGreaterThanOrEqual(500); // mocked Prisma: the handler fails
    const text = await metrics.registry.metrics();
    const line = text.split('\n').find((l) => l.startsWith('mv_http_requests_total{method="GET",route="/api/v1/hospitals'));
    expect(line).toContain(`status="${res.status}"`);
    expect(text).not.toMatch(/route="\/",status="5\d\d"/);
  });

  test('prescription safety gates are counted by rule and outcome', async () => {
    const before = (await metrics.rxGate.get()).values;
    const finding = (id, gate, severity) => ({ id, gate, severity, message: 'm' });
    const count = (vals, labels) =>
      vals
        .filter((v) => v.labels.rule === labels.rule && v.labels.outcome === labels.outcome)
        .reduce((n, v) => n + v.value, 0);
    // A major interaction without a reason: warned (refused until a reason is given).
    expect(() => requireOverrides({ findings: [finding('f1', 'INTERACTION', 'major')] }, {}, false)).toThrow();
    // The same with a reason: overridden.
    requireOverrides(
      { findings: [finding('f1', 'INTERACTION', 'major')] },
      { f1: 'Benefit outweighs the risk here, monitored' },
      false,
    );
    const after = (await metrics.rxGate.get()).values;
    expect(
      count(after, { rule: 'INTERACTION', outcome: 'warned' }) -
        count(before, { rule: 'INTERACTION', outcome: 'warned' }),
    ).toBe(1);
    expect(
      count(after, { rule: 'INTERACTION', outcome: 'overridden' }) -
        count(before, { rule: 'INTERACTION', outcome: 'overridden' }),
    ).toBe(1);
  });

  test('the metrics port answers /metrics and nothing else', async () => {
    const server = metrics.startMetricsServer(0);
    await new Promise((r) => server.once('listening', r));
    const { port } = server.address();
    const get = (path) =>
      new Promise((resolve, reject) => {
        httpGet({ host: '127.0.0.1', port, path }, (res) => {
          let data = '';
          res.on('data', (c) => (data += c));
          res.on('end', () => resolve({ status: res.statusCode, data }));
        })
          .on('error', reject)
          .end();
      });
    const ok = await get('/metrics');
    expect(ok.status).toBe(200);
    expect(ok.data).toContain('mv_process_');
    expect((await get('/api/v1/auth/me')).status).toBe(404);
    server.close();
  });

  test('a scraped gauge whose read fails exports no sample, not 0 (Gate 12: a reset read as an increase)', async () => {
    let fail = false;
    metrics.scrapedGauge('mv_test_scraped', 'test only', [], async (set) => {
      if (fail) throw new Error('database unreachable');
      set({}, 207);
    });
    const sample = async () => (await metrics.registry.metrics()).split('\n').find((l) => l.startsWith('mv_test_scraped '));
    expect(await sample()).toBe('mv_test_scraped 207');
    fail = true;
    expect(await sample()).toBeUndefined();
    fail = false;
    expect(await sample()).toBe('mv_test_scraped 207');
    metrics.registry.removeSingleMetric('mv_test_scraped');
  });
});

describe('tracing never exports a URL (12.5)', () => {
  test('identifier-bearing attributes are dropped; the route template and status stay', () => {
    const attrs = sanitizeAttributes({
      'http.route': '/api/v1/patients/:patientId',
      'http.request.method': 'GET',
      'http.response.status_code': 200,
      'url.path': '/api/v1/patients/cmcanarypatient00000001ab',
      'url.query': 'phone=9876501234',
      'url.full': 'http://api/api/v1/patients/cmcanarypatient00000001ab',
      'http.target': '/api/v1/patients/cmcanarypatient00000001ab',
      'client.address': '10.0.0.7',
      'user_agent.original': 'Mozilla',
      'mv.request_id': '0190e2b0-0000-7000-8000-000000000001',
    });
    expect(Object.keys(attrs).sort()).toEqual(
      ['http.request.method', 'http.response.status_code', 'http.route', 'mv.request_id'].sort(),
    );
  });

  test('spans are renamed to the route template before export', async () => {
    const exported = [];
    const exporter = new SanitizingExporter({
      export: (spans, done) => {
        exported.push(...spans.map((s) => ({ name: s.name, attributes: s.attributes })));
        done({ code: 0 });
      },
      shutdown: async () => {},
    });
    await new Promise((done) =>
      exporter.export(
        [
          {
            name: 'GET /api/v1/patients/cmcanarypatient00000001ab',
            attributes: {
              'http.route': '/api/v1/patients/:patientId',
              'http.request.method': 'GET',
              'url.path': '/api/v1/patients/cmcanarypatient00000001ab',
            },
          },
          { name: 'GET /api/v1/unknown/cmcanarypatient00000001ab', attributes: {} },
        ],
        done,
      ),
    );
    expect(exported.map((s) => s.name)).toEqual(['GET /api/v1/patients/:patientId', 'GET']);
    expect(JSON.stringify(exported)).not.toContain('cmcanarypatient');
  });
});
