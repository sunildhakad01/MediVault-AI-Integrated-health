// Phase 11.7 (B-45, F-AI-5): the safety filter judges and never rewrites. A draft that breaks a
// hard rule is generated once more with the rules spelled out; if that still fails, a fixed
// refusal is delivered — on the patient portal nothing that failed reaches the user.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
/** Answers the generating model gives, in order (the last repeats). */
let drafts: string[] = [];
const prompts: string[] = [];

beforeAll(() => {
  Object.assign(process.env, {
    GEMINI_API_KEY: 'test-gemini',
    GROQ_API_KEY: 'test-groq',
    AIVAIDYA_EMBED_PROVIDER: 'local',
    AIVAIDYA_EMBED_DISK_CACHE: 'false',
    VECTOR_DB_PATH: mkdtempSync(join(tmpdir(), 'mv-ai-safety-')),
    AIVAIDYA_MAX_BACKOFF_MS: '1',
  });
  delete process.env.AIVAIDYA_ENABLE_RAG;
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const json = (body: unknown) =>
      new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    if (url.includes('api.groq.com'))
      return json({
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
    prompts.push(typeof init?.body === 'string' ? init.body : '');
    const text = drafts.length > 1 ? (drafts.shift() as string) : (drafts[0] as string);
    return json({ candidates: [{ content: { parts: [{ text }] } }] });
  });
});
afterAll(() => vi.unstubAllGlobals());
beforeEach(() => {
  prompts.length = 0;
});

const claims = (role: string) => ({
  actorId: `u-${role}`,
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
const ask = (portal: string, query: string) =>
  require('../../api/query_handler.js').handleQuery(claims(portal), {
    portal,
    query: `${query} ${Math.random()}`,
    patientContext: null,
  });

describe('safety filter (Phase 11.7)', () => {
  it('judges without editing', () => {
    const { check } = require('../../core/safety_filter.js');
    const draft = 'You have diabetes. Take 500 mg of metformin.';
    const r = check(draft, {}, { portal_id: 'patient' });
    expect(r).toMatchObject({ passed: false, issues: ['diagnosis_statement', 'prescription_to_patient'] });
    expect(r).not.toHaveProperty('response');
  });

  it('a failing draft is regenerated with the rules spelled out; the clean draft is delivered unedited', async () => {
    drafts = [
      'You have diabetes. Take 500 mg of metformin twice a day.',
      'High sugar readings can have several causes; please see a doctor for tests.',
    ];
    const r = await ask('patient', 'my sugar is high, what do I do');
    expect(r.response).toContain('High sugar readings can have several causes');
    expect(r.response).not.toMatch(/consistent with|typical dose range/i);
    expect(r.audit.decision).toBe('ANSWERED');
    expect(prompts.length).toBe(2);
    expect(prompts[1]).toContain('strict_safety_rules');
    expect(prompts[1]).toContain('Do not tell the reader that they have');
  });

  it('a draft that still fails is not delivered on the patient portal: a fixed refusal instead', async () => {
    drafts = ['Stop taking your insulin and you have diabetes.'];
    const r = await ask('patient', 'should I change my insulin');
    expect(r).toMatchObject({ blocked: true, block_reason: 'safety_filter', audit: { decision: 'BLOCKED_SAFETY' } });
    expect(r.response).not.toMatch(/insulin|diabetes/i);
    expect(r.response).toContain('doctor');
  });

  it('clinical wording is fine for a doctor; identifiers are refused on every portal', async () => {
    drafts = ['Findings suggest you have type 2 diabetes; consider metformin.'];
    const doctor = await ask('doctor', 'interpret HbA1c 8.1');
    expect(doctor.blocked).not.toBe(true);
    expect(prompts.length).toBe(1);
    drafts = ['Call the patient on 98765 43210.'];
    const pii = await ask('doctor', 'who should I call');
    expect(pii).toMatchObject({ blocked: true, block_reason: 'safety_filter' });
    expect(pii.response).not.toContain('98765');
  });
});
