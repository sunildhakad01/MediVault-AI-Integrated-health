// Phase 11.3 (B-16, D-6): the response and semantic caches serve an answer only back to the
// user it was made for, only after the consent step, never for a question that needs a
// patient's records and never when the question or answer carries anything personal. A hit
// counts as a hit and names no model. Providers are stubbed; "served from cache" means the
// generating model was not called.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
let generated = 0;
let needsRecords = false;

const reply = (status: number, json: unknown) =>
  new Response(JSON.stringify(json), { status, headers: { 'content-type': 'application/json' } });

beforeAll(() => {
  Object.assign(process.env, {
    GEMINI_API_KEY: 'test-gemini',
    GROQ_API_KEY: 'test-groq',
    AIVAIDYA_EMBED_PROVIDER: 'local',
    AIVAIDYA_EMBED_DISK_CACHE: 'false',
    VECTOR_DB_PATH: mkdtempSync(join(tmpdir(), 'mv-ai-cache-')),
    AIVAIDYA_MAX_BACKOFF_MS: '1',
  });
  delete process.env.AIVAIDYA_ENABLE_RAG;
  delete process.env.REDIS_URL;
  vi.stubGlobal('fetch', async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.includes('api.groq.com'))
      return reply(200, {
        choices: [
          {
            message: {
              content: JSON.stringify({
                intent: 'general_health',
                confidence: 0.9,
                urgency: 'normal',
                needs_patient_records: needsRecords,
                entities: [],
              }),
            },
          },
        ],
      });
    if (url.includes(':generateContent')) {
      generated += 1;
      return reply(200, {
        candidates: [{ content: { parts: [{ text: 'Dengue spreads through Aedes mosquito bites.' }] } }],
      });
    }
    return reply(503, {});
  });
});
afterAll(() => vi.unstubAllGlobals());
beforeEach(() => {
  generated = 0;
  needsRecords = false;
});

const claims = (actorId: string, over = {}) => ({
  actorId,
  role: 'patient',
  hospitalId: null,
  patientId: `p-${actorId}`,
  purpose: null,
  consentGrantId: null,
  basis: 'SELF',
  requestId: 'r',
  bodyHash: 'x',
  iss: 'medivault-api',
  aud: 'ai-vaidya',
  iat: 0,
  exp: 0,
  jti: 'j',
  ...over,
});
const ask = (actorId: string, query: string) => {
  const { handleQuery } = require('../../api/query_handler.js');
  return handleQuery(claims(actorId), {
    portal: 'patient',
    query,
    patientContext: { patient_id: `p-${actorId}`, included: ['DEMOGRAPHICS'], patient_age: 30 },
    identifiers: { patient: [`Person ${actorId}`] },
  });
};

describe('AI caches', () => {
  it('serve a general answer again only to the same user, as a hit with no model', async () => {
    const telemetry = require('../../core/telemetry.js');
    telemetry.reset();
    const first = await ask('alpha', 'How does dengue spread?');
    expect(first.cached).not.toBe(true);
    const made = generated;
    expect(made).toBeGreaterThan(0);

    const again = await ask('alpha', 'How does dengue spread?');
    expect(again).toMatchObject({ cached: true, audit: { decision: 'CACHE_HIT', providers: [] } });
    expect(generated).toBe(made);
    expect(telemetry.getStats().cache_hit_rate).toBe(0.5);

    // Another user asking the same question gets their own answer.
    const other = await ask('beta', 'How does dengue spread?');
    expect(other.cached).not.toBe(true);
    expect(generated).toBeGreaterThan(made);
  });

  it('never cache a question that needs the patient’s records', async () => {
    needsRecords = true;
    await ask('gamma', 'Is my blood pressure trend worrying?');
    const made = generated;
    const again = await ask('gamma', 'Is my blood pressure trend worrying?');
    expect(again.cached).not.toBe(true);
    expect(generated).toBeGreaterThan(made);
  });

  it('never cache when the question carries anything personal', async () => {
    await ask('delta', 'Person delta here, my number is 9876501234: how does dengue spread?');
    const made = generated;
    const again = await ask('delta', 'Person delta here, my number is 9876501234: how does dengue spread?');
    expect(again.cached).not.toBe(true);
    expect(generated).toBeGreaterThan(made);
  });

  it('the PHI check flags placeholders and identifier patterns, not ordinary medical text', () => {
    const { containsPhi } = require('../../core/deidentify.js');
    expect(containsPhi('Advice for [PATIENT]: rest.')).toBe(true);
    expect(containsPhi('Seen on [DATE_1, about 3 months ago].')).toBe(true);
    expect(containsPhi('Call 98765 01234')).toBe(true);
    expect(containsPhi('MRN MV-ABCDEFGHJK')).toBe(true);
    expect(containsPhi('Dengue spreads through Aedes mosquito bites; platelets below 100000 need review.')).toBe(false);
  });
});
