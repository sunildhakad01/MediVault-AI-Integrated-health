// Phase 11.9: D-1 (allow-lists are hierarchical, the remap guard runs on the model path, the
// classifier is told the portal's permitted intents), D-2 (boot-time model probe marks a
// decommissioned model gone), D-5 (no markup fragments from the fetcher), D-7 (the embedding
// tag names the model that produced the vectors). Providers are stubbed.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
let groqIntent = 'health_education';
const groqPrompts: string[] = [];
const geminiCalls: string[] = [];

beforeAll(() => {
  Object.assign(process.env, {
    GEMINI_API_KEY: 'test-gemini',
    GROQ_API_KEY: 'test-groq',
    AIVAIDYA_PRIMARY_MODEL: 'gemini-retired-model',
    AIVAIDYA_SECONDARY_MODEL: 'gemini-live-model',
    AIVAIDYA_MAX_BACKOFF_MS: '1',
  });
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const json = (status: number, body: unknown) =>
      new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (url.includes('api.groq.com')) {
      groqPrompts.push(typeof init?.body === 'string' ? init.body : '');
      return json(200, {
        choices: [
          {
            message: {
              content: JSON.stringify({
                intent: groqIntent,
                confidence: 0.9,
                urgency: 'normal',
                needs_patient_records: false,
                entities: [],
              }),
            },
          },
        ],
      });
    }
    geminiCalls.push(url);
    if (url.includes('gemini-retired-model')) return json(404, { error: { message: 'model not found' } });
    return json(200, { candidates: [{ content: { parts: [{ text: 'ok' }] } }] });
  });
});
afterAll(() => vi.unstubAllGlobals());

describe('D-1 intent policy', () => {
  it('allow-lists are hierarchical: every patient-tier intent is allowed for doctors and hospital staff', () => {
    const { PORTAL_POLICIES, PATIENT_TIER, CLINICAL_TIER } = require('../../config/portal_policies.js');
    for (const intent of PATIENT_TIER) {
      expect(PORTAL_POLICIES.doctor.allowed_intents, intent).toContain(intent);
      expect(PORTAL_POLICIES.hospital.allowed_intents, intent).toContain(intent);
    }
    // ...but the patient portal does not get the clinical tier, and admins get neither.
    for (const intent of CLINICAL_TIER.filter((i: string) => !PATIENT_TIER.includes(i)))
      expect(PORTAL_POLICIES.patient.allowed_intents, intent).not.toContain(intent);
    expect(PORTAL_POLICIES.admin.allowed_intents).not.toContain('health_education');
  });

  it('the model path: a doctor question labelled with a patient-tier intent is allowed; the prompt lists the permitted intents', async () => {
    const { classifyIntent, checkIntentAllowed } = require('../../core/intent_classifier.js');
    groqIntent = 'health_education';
    const c = await classifyIntent('what does the guideline say about hypertension in pregnancy?', 'doctor');
    expect(checkIntentAllowed(c.intent, 'doctor')).toBe(true);
    const prompt = JSON.parse(groqPrompts.at(-1) ?? '{}').messages?.[0]?.content ?? '';
    expect(prompt).toContain('"doctor" portal');
    expect(prompt.split('INTENTS THIS PORTAL CANNOT SERVE')[0]).toContain('health_education');
  });

  it('an unknown intent from the model falls back to the portal default; a clinical escalation from a patient stays blocked', async () => {
    const { classifyIntent, checkIntentAllowed, blockReasonFor } = require('../../core/intent_classifier.js');
    groqIntent = 'made_up_intent';
    const odd = await classifyIntent(`explain cholesterol ${Math.random()}`, 'patient');
    expect(checkIntentAllowed(odd.intent, 'patient')).toBe(true);
    groqIntent = 'differential_diagnosis';
    const esc = await classifyIntent(`what are my differential diagnoses ${Math.random()}`, 'patient');
    expect(checkIntentAllowed(esc.intent, 'patient')).toBe(false);
    expect(blockReasonFor(esc.intent, 'patient')).toBe('patient_requested_clinical_tier');
  });
});

describe('D-2 model probe at start', () => {
  it('a decommissioned model is found at start and skipped afterwards', async () => {
    const { probeModels } = require('../../server.js');
    const { callLLM, resetBreakers } = require('../../core/llm_client.js');
    resetBreakers();
    const probe = await probeModels();
    expect(probe.results).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ model: 'gemini-retired-model', status: 'GONE_404', fatal: true }),
        expect.objectContaining({ model: 'gemini-live-model', ok: true }),
      ]),
    );
    geminiCalls.length = 0;
    const r = await callLLM({ systemPrompt: 's', userMessage: 'u' });
    expect(r.model_used).toBe('gemini-live-model');
    expect(geminiCalls.some((u) => u.includes('gemini-retired-model'))).toBe(false);
  });
});

describe('D-5 / D-7 corpus', () => {
  it('the fetcher decodes escaped markup before stripping it; stored chunks are repaired without touching real words', () => {
    const { clean, stripFragments } = require('../../rag/knowledge_base/fetchers/_util.js');
    expect(clean('&lt;span class="qt0"&gt;Diabetes&lt;/span&gt; is common &amp; treatable')).toBe(
      'Diabetes is common & treatable',
    );
    expect(clean('normal life span of red cells')).toBe('normal life span of red cells');
    expect(
      stripFragments(
        'From MedlinePlus: span class="qt0" Diabetes /span: # Diabetes\n\nWhat is it ? p Diabetes , also',
        { medline: true },
      ),
    ).toBe('From MedlinePlus: Diabetes: # Diabetes\n\nWhat is it? Diabetes, also');
    expect(stripFragments('p < 0.05 in the trial')).toBe('p < 0.05 in the trial');
  });

  it('cleanChunk repairs metadata and text, flags the vector for re-embedding, and retags the model', () => {
    const { cleanChunk } = require('../../rag/clean_corpus.js');
    const d = {
      content: 'What is diabetes ? p Diabetes is',
      embed_text: 'From MedlinePlus: span class="qt0" Diabetes /span: What is diabetes ? p Diabetes is',
      metadata: {
        source: 'medlineplus_diabetes',
        source_name: 'MedlinePlus: span class="qt0" Diabetes /span',
        heading_path: ['span class="qt0" Diabetes /span'],
        embedding_model: 'st:local-feature-hash-384',
      },
    };
    expect(cleanChunk(d, 'st:bge-small-medivault')).toEqual({ metadata: true, text: true, retagged: true });
    expect(d).toMatchObject({
      needs_reembed: true,
      metadata: {
        source_name: 'MedlinePlus: Diabetes',
        heading_path: ['Diabetes'],
        embedding_model: 'st:bge-small-medivault',
      },
    });
    expect(d.embed_text).not.toMatch(/span|\bp\b/);
  });

  it('the embedding tag names the sentence-transformers model', () => {
    const { execFileSync } = require('node:child_process');
    const out = execFileSync(
      process.execPath,
      ['-e', "console.log(require('./config/rag_config').RAG_VERSIONS.embeddingModel)"],
      {
        cwd: new URL('../..', import.meta.url),
        env: { ...process.env, AIVAIDYA_EMBED_PROVIDER: 'st', AIVAIDYA_ST_MODEL: '/models/bge-small-medivault' },
      },
    );
    expect(String(out).trim()).toBe('st:bge-small-medivault');
  });
});
