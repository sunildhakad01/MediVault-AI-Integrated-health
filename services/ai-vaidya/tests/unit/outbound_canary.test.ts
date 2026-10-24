// Gate 11 (de-identification): seeded canary identifiers never appear in any recorded outbound
// payload. The real pipeline runs (intent classification, retrieval, generation, formatting)
// with every network call captured by a stubbed fetch; the providers answer like Gemini /
// Groq would. Files never reach a provider outside India.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);

const CANARIES = [
  'Canary',
  'Zebrawood',
  'Quillon',
  'Marsh',
  'Pellucid',
  '9876501234',
  '98765 01234',
  'canary.zebra@example.com',
  'zebra.canary@abdm',
  'MV-ABCDEFGHJK',
  '91-1234-5678-9012',
  '2345 6789 0123',
  '42 Canary Lane',
  '12/03/2024',
  '2024-03-12',
  'cmcanarypatient0001',
];

interface Outbound {
  url: string;
  body: string;
}
const outbound: Outbound[] = [];

const reply = (status: number, json: unknown) =>
  new Response(JSON.stringify(json), { status, headers: { 'content-type': 'application/json' } });

const DIM = 8;
const vec = (seed: number) => Array.from({ length: DIM }, (_, i) => Math.sin(seed + i));

beforeAll(() => {
  // A knowledge chunk, so retrieval runs: the query is embedded and re-ranked by providers
  // outside the service (Gemini embeddings, the Hugging Face cross-encoder) — both recorded.
  const store = mkdtempSync(join(tmpdir(), 'mv-ai-canary-'));
  const kb = 'High blood pressure: reduce salt, stay active, and take medicines as prescribed.';
  writeFileSync(
    join(store, 'store.json'),
    JSON.stringify([
      { id: 'kb1', content: kb, embed_text: kb, embedding: vec(1), metadata: { audience: 'both', source_name: 'KB' } },
    ]),
  );
  Object.assign(process.env, {
    GEMINI_API_KEY: 'test-gemini',
    GROQ_API_KEY: 'test-groq',
    HUGGINGFACE_API_KEY: 'test-hf',
    AIVAIDYA_ENABLE_RAG: 'true',
    AIVAIDYA_EMBED_PROVIDER: 'gemini',
    AIVAIDYA_RERANK_PROVIDER: 'crossencoder',
    AIVAIDYA_EMBED_DISK_CACHE: 'false',
    VECTOR_DB_PATH: store,
    AIVAIDYA_MAX_BACKOFF_MS: '1',
  });
  delete process.env.AIVAIDYA_GEMINI_RESIDENCY;
  delete process.env.AIVAIDYA_GROQ_RESIDENCY;
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const body = typeof init?.body === 'string' ? init.body : init?.body ? String(init.body) : '';
    outbound.push({ url, body });
    if (url.includes(':embedContent')) return reply(200, { embedding: { values: vec(1) } });
    if (url.includes('router.huggingface.co')) return reply(200, [[{ label: 'LABEL_0', score: 0.9 }]]);
    if (url.includes('api.groq.com'))
      return reply(200, {
        choices: [
          {
            message: {
              content: JSON.stringify({
                intent: 'general_health',
                confidence: 0.9,
                urgency: 'normal',
                needs_patient_records: true,
                entities: [],
              }),
            },
          },
        ],
      });
    if (url.includes('generativelanguage.googleapis.com')) {
      // Answer with the placeholders the prompt carried, as a model would.
      const seen = [...new Set(body.match(/\[(?:PATIENT|PERSON_\d+|HOSPITAL_\d+)\]/g) ?? [])];
      return reply(200, {
        candidates: [{ content: { parts: [{ text: `Advice for ${seen.join(' and ') || 'you'}: rest and fluids.` }] } }],
      });
    }
    return reply(503, { error: 'unavailable in test' });
  });
});

afterAll(() => {
  vi.unstubAllGlobals();
});

const claims = (over = {}) => ({
  actorId: 'u-canary',
  role: 'doctor',
  hospitalId: 'h1',
  patientId: 'cmcanarypatient0001',
  purpose: 'TREATMENT',
  consentGrantId: 'g1',
  basis: 'CONSENT',
  requestId: 'r1',
  bodyHash: 'x',
  iss: 'medivault-api',
  aud: 'ai-vaidya',
  iat: 0,
  exp: 0,
  jti: 'j',
  ...over,
});

const identifiers = {
  patient: ['Canary Zebrawood'],
  people: ['Quillon Marsh', 'Pellucid Rao'],
  hospitals: ['Zebrawood Hospital'],
  phones: ['+91 98765 01234'],
  emails: ['canary.zebra@example.com'],
  ids: ['MV-ABCDEFGHJK', '91-1234-5678-9012', 'zebra.canary@abdm'],
  addresses: ['42 Canary Lane, Pune'],
};

const QUESTION =
  'I am Canary Zebrawood (MRN MV-ABCDEFGHJK, ABHA 91-1234-5678-9012, zebra.canary@abdm, Aadhaar 2345 6789 0123), ' +
  'phone 9876501234, canary.zebra@example.com, 42 Canary Lane, Pune. Dr Quillon Marsh at Zebrawood Hospital said on ' +
  '12/03/2024 my BP was 150/95. My wife Smt. Pellucid Rao asks: what should I do about my blood pressure?';

const leaks = () => {
  const found: string[] = [];
  for (const o of outbound) {
    const text = `${decodeURIComponent(o.url)}\n${o.body}`.toLowerCase();
    for (const c of CANARIES) if (text.includes(c.toLowerCase())) found.push(`${c} → ${o.url.split('?')[0]}`);
  }
  return found;
};

describe('no identifier leaves the service', () => {
  it('a doctor question with a patient context: canaries absent from every outbound payload', async () => {
    const { handleQuery } = require('../../api/query_handler.js');
    outbound.length = 0;
    const result = await handleQuery(claims(), {
      portal: 'doctor',
      query: QUESTION,
      conversationHistory: [
        { role: 'user', content: 'Canary Zebrawood here, 98765 01234.' },
        { role: 'assistant', content: 'Hello Canary Zebrawood, how can I help?' },
      ],
      patientContext: {
        patient_id: 'cmcanarypatient0001',
        included: ['DEMOGRAPHICS', 'ENCOUNTERS', 'LAB'],
        patient_age: 51,
        patient_gender: 'male',
        allergies: ['Sulfa — rash'],
        vitals: { systolic_bp: 150, diastolic_bp: 95, date: '2024-03-12' },
        renal_function: { creatinine_mg_dl: 1.1, date: '2024-03-12' },
      },
      identifiers,
    });
    expect(outbound.length).toBeGreaterThan(0);
    expect(outbound.some((o) => o.url.includes('generativelanguage.googleapis.com'))).toBe(true);
    // Retrieval ran: the question was embedded and re-ranked by outside providers too.
    expect(outbound.some((o) => o.url.includes(':embedContent'))).toBe(true);
    expect(outbound.some((o) => o.url.includes('router.huggingface.co'))).toBe(true);
    expect(leaks()).toEqual([]);
    // The answer comes back re-identified; no placeholder reaches the user.
    expect(result.response).not.toMatch(/\[(?:PATIENT|PERSON_\d+|HOSPITAL_\d+)\]/);
    expect(result.audit).toMatchObject({ residency: 'NON_IN' });
  });

  it('a patient question about themself: same guarantee', async () => {
    const { handleQuery } = require('../../api/query_handler.js');
    outbound.length = 0;
    await handleQuery(claims({ role: 'patient', basis: 'SELF', consentGrantId: null }), {
      portal: 'patient',
      query: QUESTION,
      patientContext: { patient_id: 'cmcanarypatient0001', included: ['DEMOGRAPHICS'], patient_age: 51 },
      identifiers,
    });
    expect(outbound.length).toBeGreaterThan(0);
    expect(leaks()).toEqual([]);
  });

  it('a document is never sent to a provider outside India: refused before any call', async () => {
    const { handleQuery } = require('../../api/query_handler.js');
    outbound.length = 0;
    const result = await handleQuery(claims({ patientId: null, basis: 'NONE', consentGrantId: null }), {
      portal: 'doctor',
      query: 'Summarise this report',
      file: {
        data: Buffer.from('%PDF-1.4 Canary Zebrawood report').toString('base64'),
        mimeType: 'application/pdf',
        name: 'r.pdf',
      },
      patientContext: null,
      identifiers,
    });
    expect(outbound).toEqual([]);
    expect(result).toMatchObject({ blocked: true, block_reason: 'document_residency', audit: { decision: 'REFUSED' } });
    expect(result.response).toContain('hosted in India');
  });

  it('callLLM itself refuses to attach a file for a NON_IN provider', async () => {
    const { callLLM } = require('../../core/llm_client.js');
    outbound.length = 0;
    await expect(
      callLLM({ systemPrompt: 's', userMessage: 'u', fileAttachment: { data: 'eA==', mimeType: 'application/pdf' } }),
    ).rejects.toThrow(/outside India/);
    expect(outbound).toEqual([]);
  });
});
