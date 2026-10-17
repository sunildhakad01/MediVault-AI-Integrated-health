// Phase 11.6 (B-44, F-AI-4): deterministic emergency detection. The development set
// (tests/redflags.jsonl) guards against regressions; the held-out set (tests/redflags_holdout.jsonl,
// written after the rules and never tuned on) is measured and reported, not asserted at the
// target — see the gate report. Every label is pending clinical review.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { detectRedFlag } = require('../../core/red_flags.js');
const { evaluate, SETS } = require('../../scripts/redflags_eval.js');

describe('red-flag detection', () => {
  it('development set: sensitivity ≥ 0.95 and specificity ≥ 0.95 (regression guard)', () => {
    const r = evaluate(SETS[0]);
    expect(r.cases).toBeGreaterThanOrEqual(200);
    expect(r.sensitivity).toBeGreaterThanOrEqual(0.95);
    expect(r.specificity).toBeGreaterThanOrEqual(0.95);
  });

  it('held-out set: measured (reported in the gate, not asserted at the target)', () => {
    const r = evaluate(SETS[1]);
    expect(r.cases).toBeGreaterThan(0);
    expect(r.specificity).toBeGreaterThanOrEqual(0.9);
  });

  it('stays fast on pathological input (no catastrophic backtracking)', () => {
    const inputs = [
      'chest '.repeat(330),
      'a '.repeat(1000),
      `${'my baby '.repeat(200)}x`,
      `${'seene mein '.repeat(150)}`,
      `${'no '.repeat(600)}chest pain`,
      'x'.repeat(2000),
    ];
    for (const t of inputs) {
      const started = performance.now();
      detectRedFlag(t.slice(0, 2000));
      expect(performance.now() - started).toBeLessThan(100);
    }
  });

  it('the brief’s false positives and idioms are not emergencies; acute reports are', () => {
    for (const t of [
      'What is a stroke?',
      'How do I avoid heat stroke this summer?',
      'That was a stroke of luck',
      'no chest pain today',
    ])
      expect(detectRedFlag(t).emergency, t).toBe(false);
    for (const t of [
      'I think my father is having a stroke',
      'chest pain and I feel faint right now',
      'saans nahi aa rahi',
    ])
      expect(detectRedFlag(t).emergency, t).toBe(true);
    expect(detectRedFlag('saans nahi aa rahi')).toMatchObject({ language: 'hinglish', needsClinicalReview: true });
  });
});

describe('in the pipeline', () => {
  const outbound: string[] = [];
  let urgency = 'normal';
  beforeAll(() => {
    Object.assign(process.env, {
      GEMINI_API_KEY: 'test-gemini',
      GROQ_API_KEY: 'test-groq',
      AIVAIDYA_EMBED_PROVIDER: 'local',
      AIVAIDYA_EMBED_DISK_CACHE: 'false',
      VECTOR_DB_PATH: mkdtempSync(join(tmpdir(), 'mv-ai-redflag-')),
      AIVAIDYA_MAX_BACKOFF_MS: '1',
    });
    delete process.env.AIVAIDYA_ENABLE_RAG;
    vi.stubGlobal('fetch', async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      outbound.push(url);
      const body = url.includes('api.groq.com')
        ? {
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    intent: 'general_health',
                    confidence: 0.9,
                    urgency,
                    needs_patient_records: false,
                    entities: [],
                  }),
                },
              },
            ],
          }
        : { candidates: [{ content: { parts: [{ text: 'General advice.' }] } }] };
      return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    });
  });
  afterAll(() => vi.unstubAllGlobals());

  const claims = {
    actorId: 'u-rf',
    role: 'patient',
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
  };
  const ask = (query: string) =>
    require('../../api/query_handler.js').handleQuery(claims, { portal: 'patient', query, patientContext: null });

  it('a deterministic red flag answers with the fixed emergency response before any model call', async () => {
    outbound.length = 0;
    const r = await ask('my husband has crushing chest pain right now');
    expect(r).toMatchObject({ urgency: 'emergency', audit: { decision: 'EMERGENCY' } });
    expect(r.response).toContain('112');
    expect(outbound).toEqual([]);
  });

  it('the model can only escalate: its "emergency" turns an undetected question into the emergency response', async () => {
    urgency = 'emergency';
    const r = await ask(`something feels very wrong with my body ${Math.random()}`);
    expect(r).toMatchObject({ urgency: 'emergency', audit: { decision: 'EMERGENCY' } });
    urgency = 'normal';
  });
});
