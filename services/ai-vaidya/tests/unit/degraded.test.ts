// Phase 11.8 (B-47, B-48): with the configured embedder down, retrieval is switched off for the
// answer — never a vector from another model compared with the index — and the answer says it
// has no knowledge-base sources. With every model down, the extract-only (degraded) answer goes
// through the same safety filter, dosage guardrail and audit as any answer.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
let stUp = true;
let modelsUp = true;
const DIM = 8;
const vec = (seed: number) => Array.from({ length: DIM }, (_, i) => Math.sin(seed + i));

beforeAll(() => {
  const dir = mkdtempSync(join(tmpdir(), 'mv-ai-degraded-'));
  const doc = (id: string, content: string, seed: number) => ({
    id,
    content,
    embed_text: content,
    embedding: vec(seed),
    metadata: { audience: 'both', source_name: 'Synthetic KB' },
  });
  writeFileSync(
    join(dir, 'store.json'),
    JSON.stringify([
      doc(
        'd1',
        'Dengue spreads through the bite of an infected Aedes mosquito; it does not spread person to person.',
        1,
      ),
      doc('d2', 'Malaria camps: for the district malaria screening camp call 98765 43210 to register.', 2),
    ]),
  );
  Object.assign(process.env, {
    GEMINI_API_KEY: 'test-gemini',
    GROQ_API_KEY: 'test-groq',
    AIVAIDYA_EMBED_PROVIDER: 'st',
    AIVAIDYA_ST_URL: 'http://st.test',
    AIVAIDYA_EMBED_DISK_CACHE: 'false',
    AIVAIDYA_ENABLE_RAG: 'true',
    AIVAIDYA_ENABLE_CRAG: 'false',
    AIVAIDYA_ENABLE_GRAPHRAG: 'false',
    AIVAIDYA_RERANK_PROVIDER: 'tfidf',
    VECTOR_DB_PATH: dir,
    AIVAIDYA_MAX_BACKOFF_MS: '1',
  });
  vi.stubGlobal('fetch', async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const json = (status: number, body: unknown) =>
      new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (url.startsWith('http://st.test')) return stUp ? json(200, { embeddings: [vec(1)] }) : json(503, {});
    if (!modelsUp) return json(503, { error: 'down' });
    if (url.includes('api.groq.com'))
      return json(200, {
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
    return json(200, { candidates: [{ content: { parts: [{ text: 'Dengue spreads through mosquito bites.' }] } }] });
  });
});
afterAll(() => vi.unstubAllGlobals());

const claims = {
  actorId: 'u-deg',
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
  require('../../api/query_handler.js').handleQuery(claims, {
    portal: 'patient',
    query: `${query} ${Math.random()}`,
    patientContext: null,
  });

describe('embedder down (B-48)', () => {
  it('the embedding call fails instead of returning a vector from another model', async () => {
    stUp = false;
    const { getEmbedding, EmbeddingUnavailableError } = require('../../rag/embeddings.js');
    await expect(getEmbedding(`dengue ${Math.random()}`)).rejects.toBeInstanceOf(EmbeddingUnavailableError);
    stUp = true;
  });

  it('retrieval is switched off and the answer says it has no knowledge-base sources', async () => {
    stUp = false;
    modelsUp = true;
    const r = await ask('How does dengue spread?');
    expect(r.sources).toEqual([]);
    expect(r.response).toContain('knowledge base could not be searched');
    expect(r.audit.decision).toBe('ANSWERED');
    stUp = true;
  });
});

describe('every model down (B-47)', () => {
  it('the degraded answer quotes the sources, with its disclaimer, audited as DEGRADED', async () => {
    stUp = true;
    modelsUp = false;
    const r = await ask('How does dengue spread mosquito bite?');
    expect(r).toMatchObject({ degraded: true, audit: { decision: 'DEGRADED' } });
    expect(r.response).toContain('Aedes mosquito');
    expect(r.disclaimer).toMatch(/AI generation is unavailable/);
    modelsUp = true;
  });

  it('an extract that fails the safety filter is left out; with none left, nothing is delivered', async () => {
    stUp = true;
    modelsUp = false;
    const kept = await ask('malaria screening camp register call');
    expect(kept.response).not.toContain('98765');
    expect(kept.response).toContain('Aedes mosquito');
    const { vectorStore } = require('../../rag/vector_store.js');
    const all = vectorStore.documents;
    vectorStore.documents = all.filter((d: { id: string }) => d.id === 'd2');
    const refused = await ask('malaria screening camp register call');
    expect(refused).toMatchObject({ blocked: true, block_reason: 'safety_filter' });
    expect(refused.response).not.toContain('98765');
    vectorStore.documents = all;
    modelsUp = true;
  });
});
