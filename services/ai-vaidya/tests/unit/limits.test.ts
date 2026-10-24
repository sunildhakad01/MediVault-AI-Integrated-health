// Phase 11.12: the disclaimer is joined to every answer on the server (AI-9), the service keeps
// its own deadline (AI-11), and token usage and cost are reported for the audit and the caps
// (AI-10) — cost only from operator-set prices. Providers are stubbed.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
let delayMs = 0;
const urls: string[] = [];

beforeAll(() => {
  Object.assign(process.env, {
    GEMINI_API_KEY: 'test-gemini',
    GROQ_API_KEY: 'test-groq',
    AIVAIDYA_PRIMARY_MODEL: 'gemini-test-primary',
    AIVAIDYA_FAST_MODEL: 'groq-test-fast',
    AIVAIDYA_EMBED_PROVIDER: 'local',
    AIVAIDYA_EMBED_DISK_CACHE: 'false',
    VECTOR_DB_PATH: mkdtempSync(join(tmpdir(), 'mv-ai-limits-')),
    AIVAIDYA_MAX_BACKOFF_MS: '1',
  });
  delete process.env.AIVAIDYA_ENABLE_RAG;
  delete process.env.AIVAIDYA_PRICE_TABLE;
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    urls.push(url);
    if (delayMs)
      await new Promise((resolve, reject) => {
        const t = setTimeout(resolve, delayMs);
        init?.signal?.addEventListener(
          'abort',
          () => (clearTimeout(t), reject(Object.assign(new Error('aborted'), { name: 'TimeoutError' }))),
        );
      });
    const json = (body: unknown) =>
      new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    if (url.includes('api.groq.com'))
      return json({
        usage: { prompt_tokens: 40, completion_tokens: 10 },
        choices: [
          {
            message: {
              content: JSON.stringify({
                intent: 'general_health',
                confidence: 0.9,
                urgency: 'normal',
                needs_patient_records: false,
                entities: [],
              }),
            },
          },
        ],
      });
    return json({
      usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 50 },
      candidates: [{ content: { parts: [{ text: 'Drink fluids and rest.' }] } }],
    });
  });
});
afterAll(() => vi.unstubAllGlobals());
beforeEach(() => {
  delayMs = 0;
  urls.length = 0;
});

const claims = (role = 'patient') => ({
  actorId: `u-${Math.random()}`,
  role,
  hospitalId: null,
  patientId: null,
  purpose: null,
  consentGrantId: null,
  basis: 'NONE',
  requestId: 'r',
  bodyHash: 'x',
  iss: 'medivault-api',
  aud: 'ai-vaidya',
  iat: 0,
  exp: 0,
  jti: 'j',
});
const ask = (query: string, portal = 'patient') =>
  require('../../api/query_handler.js').handleQuery(claims(portal), {
    portal,
    query: `${query} ${Math.random()}`,
    patientContext: null,
  });

describe('disclaimer joined on the server (AI-9)', () => {
  it('every answer ends with its disclaimer; the bare answer is the draft', async () => {
    const r = await ask('What helps a fever?');
    expect(r.draft).toContain('Drink fluids and rest.');
    expect(r.draft).not.toContain(r.disclaimer);
    expect(r.response).toBe(`${r.draft}\n\n${r.disclaimer}`);
    expect(r.disclaimer).toMatch(/not medical diagnosis/);
  });

  it('an emergency answer carries one too', async () => {
    const r = await ask('my husband has crushing chest pain right now');
    expect(r.urgency).toBe('emergency');
    expect(r.response).toMatch(/call 112 now\.$/);
  });
});

describe('usage and cost (AI-10)', () => {
  it('tokens are always reported; cost only when every model used is priced', async () => {
    const unpriced = await ask('What helps a cough?');
    expect(unpriced.audit).toMatchObject({ inputTokens: 140, outputTokens: 60, costUsd: null });
    process.env.AIVAIDYA_PRICE_TABLE = JSON.stringify({
      'gemini-test-primary': { inputPer1M: 1, outputPer1M: 2 },
      'groq-test-fast': { inputPer1M: 0.5, outputPer1M: 1 },
    });
    const priced = await ask('What helps a sore throat?');
    // (100 × 1 + 50 × 2 + 40 × 0.5 + 10 × 1) / 1e6
    expect(priced.audit).toMatchObject({ inputTokens: 140, outputTokens: 60, costUsd: 0.00023 });
    delete process.env.AIVAIDYA_PRICE_TABLE;
  });

  it('the persona formatter goes through the model chain, not a retired model', async () => {
    await ask('Explain HbA1c and eGFR and dyslipidaemia in simple words');
    expect(urls.some((u) => u.includes('gemini-2.0-flash'))).toBe(false);
  });
});

describe('the service keeps its own deadline (AI-11)', () => {
  it('a slow provider gives an honest "took too long" within the deadline, audited', async () => {
    process.env.AIVAIDYA_DEADLINE_MS = '400';
    delayMs = 3_000;
    const started = Date.now();
    const r = await ask('What helps a headache?');
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(r.response).toContain('took too long');
    expect(r.audit).toMatchObject({ decision: 'ERROR', intent: 'deadline' });
    delete process.env.AIVAIDYA_DEADLINE_MS;
  });
});
