// Phase 11.13 (AI-13): every retrieval path honours the audience allow-list and the patient
// scope — hybrid (dense + sparse), graph-guided fetch (GraphRAG), RAPTOR summaries and the
// corrective (CRAG) pass — and the orchestrator scopes retrieval to the patient the API named,
// never to the user's own id. The store holds clinician-only chunks, other patients' records
// and a malformed patient-tagged summary; none may come back to a patient portal.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const dir = mkdtempSync(join(tmpdir(), 'mv-ai-paths-'));
const TEXT = 'Metformin in chronic kidney disease: review eGFR before continuing metformin for diabetes.';

interface Spec {
  id: string;
  audience?: string;
  patient_id?: string;
  doc_type?: string;
}
// A shared chunk, a clinician-only chunk, an untagged shared chunk, two patients' records and a
// chunk tagged with a user's id (the old fallback scope).
const CHUNKS: Spec[] = [
  { id: 'shared', audience: 'both' },
  { id: 'patient-ed', audience: 'patient' },
  { id: 'untagged' },
  { id: 'clinician-only', audience: 'clinician' },
  { id: 'record-P1', audience: 'both', patient_id: 'P-1', doc_type: 'patient_record' },
  { id: 'record-P2', audience: 'both', patient_id: 'P-2', doc_type: 'patient_record' },
  { id: 'record-U1', audience: 'both', patient_id: 'U-1', doc_type: 'patient_record' },
];
const SUMMARIES: Spec[] = [
  { id: 'sum-shared', audience: 'both' },
  { id: 'sum-clinician', audience: 'clinician' },
  { id: 'sum-P2', audience: 'both', patient_id: 'P-2' },
];
const PATIENT_AUDIENCES = ['patient', 'both'];
/** What a patient portal scoped to P-1 may see, and what it may see with no patient scope. */
const ALLOWED_P1 = new Set(['shared', 'patient-ed', 'untagged', 'record-P1', 'sum-shared']);
const ALLOWED_NONE = new Set(['shared', 'patient-ed', 'untagged', 'sum-shared']);
const ids = (hits: Array<{ id: string }>) => hits.map((h) => h.id);

beforeAll(async () => {
  Object.assign(process.env, {
    VECTOR_DB_PATH: dir,
    AIVAIDYA_EMBED_PROVIDER: 'local',
    AIVAIDYA_EMBED_DISK_CACHE: 'false',
    AIVAIDYA_ENABLE_GRAPHRAG: 'true',
    AIVAIDYA_ENABLE_RAPTOR: 'true',
  });
  const { getEmbedding } = require('../../rag/embeddings.js');
  const embedding = await getEmbedding(TEXT);
  const asChunk = (s: Spec, extra: Record<string, unknown> = {}) => ({
    id: s.id,
    content: `${TEXT} [${s.id}]`,
    embed_text: `${TEXT} [${s.id}]`,
    embedding,
    metadata: {
      ...(s.audience && { audience: s.audience }),
      ...(s.patient_id && { patient_id: s.patient_id }),
      ...(s.doc_type && { doc_type: s.doc_type }),
      source_name: s.id,
      concepts: ['metformin', 'ckd', 'diabetes_mellitus'],
      ...extra,
    },
  });
  writeFileSync(join(dir, 'store.json'), JSON.stringify(CHUNKS.map((c) => asChunk(c))));
  writeFileSync(
    join(dir, 'raptor_summaries.json'),
    JSON.stringify(SUMMARIES.map((s) => asChunk(s, { doc_type: 'raptor_summary' }))),
  );
  // Every concept points at every chunk, forbidden ones included: the fetch must filter.
  const all = CHUNKS.map((c) => c.id);
  const node = (slug: string) => ({ slug, type: 'condition', count: all.length, chunks: all });
  writeFileSync(
    join(dir, 'graph.json'),
    JSON.stringify({
      nodes: {
        metformin: node('metformin'),
        ckd: node('ckd'),
        diabetes_mellitus: node('diabetes_mellitus'),
        sglt2_inhibitor: node('sglt2_inhibitor'),
      },
      edges: [
        { from: 'metformin', to: 'sglt2_inhibitor', type: 'alternative_to', weight: 4, chunks: all },
        { from: 'ckd', to: 'sglt2_inhibitor', type: 'co_occurs', weight: 4, chunks: all },
      ],
      meta: {},
    }),
  );
});

describe('every retrieval path applies the same filters', () => {
  const cases = [
    { name: 'scoped to patient P-1', filter: { audiences: PATIENT_AUDIENCES, patient_id: 'P-1' }, allowed: ALLOWED_P1 },
    { name: 'no patient scope', filter: { audiences: PATIENT_AUDIENCES }, allowed: ALLOWED_NONE },
  ];

  for (const { name, filter, allowed } of cases) {
    it(`hybrid retrieval with GraphRAG and RAPTOR (${name})`, async () => {
      const { hybridRetrieve } = require('../../rag/retriever.js');
      // "overview" makes it a broad query, so RAPTOR summaries are fused in.
      const hits = ids(await hybridRetrieve('metformin and chronic kidney disease overview', 20, undefined, filter));
      expect(hits.length).toBeGreaterThan(0);
      expect(hits.filter((h) => !allowed.has(h))).toEqual([]);
      expect(hits).toContain('sum-shared'); // RAPTOR really ran
    });

    it(`graph-guided fetch (${name})`, async () => {
      const { augmentWithGraph } = require('../../rag/graph/graph_retriever.js');
      const { results } = await augmentWithGraph('metformin with chronic kidney disease', [], filter, 20);
      expect(results.length).toBeGreaterThan(0); // the graph really proposed chunks
      expect(ids(results).filter((h) => !allowed.has(h))).toEqual([]);
    });

    it(`RAPTOR summaries (${name})`, async () => {
      const raptor = require('../../rag/raptor/raptor_store.js');
      expect(ids(await raptor.search('metformin overview', 10, filter))).toEqual(['sum-shared']);
    });

    it(`the corrective (CRAG) pass (${name})`, async () => {
      const { correctiveRetrieve } = require('../../rag/crag.js');
      const r = await correctiveRetrieve('metformin in kidney disease', filter, [], 'low', { topK: 20 });
      expect(r.corrected).toBe(true);
      expect(ids(r.chunks).filter((h) => !allowed.has(h))).toEqual([]);
    });
  }

  it('a clinician audience sees clinician chunks but still no patient record without scope', async () => {
    const { hybridRetrieve } = require('../../rag/retriever.js');
    const hits = ids(
      await hybridRetrieve('metformin chronic kidney disease', 20, undefined, { audiences: ['clinician', 'both'] }),
    );
    expect(hits).toContain('clinician-only');
    expect(hits.filter((h) => h.startsWith('record-'))).toEqual([]);
  });
});

describe('the orchestrator scopes retrieval to the patient the API named', () => {
  const answered: string[] = [];
  beforeAll(() => {
    Object.assign(process.env, {
      GEMINI_API_KEY: 'test-gemini',
      GROQ_API_KEY: 'test-groq',
      AIVAIDYA_ENABLE_RAG: 'true',
      AIVAIDYA_ENABLE_CRAG: 'false',
      AIVAIDYA_RERANK_PROVIDER: 'tfidf',
      AIVAIDYA_MAX_BACKOFF_MS: '1',
    });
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
                  intent: 'medication_query',
                  confidence: 0.9,
                  urgency: 'normal',
                  needs_patient_records: false,
                  entities: [],
                }),
              },
            },
          ],
        });
      // The model sees the retrieved chunks in its prompt: record which ones reached it.
      answered.push(String(init?.body ?? ''));
      return json({ candidates: [{ content: { parts: [{ text: 'Review kidney function with your doctor.' }] } }] });
    });
  });
  afterAll(() => vi.unstubAllGlobals());

  const ask = (patientId: string | null) =>
    require('../../api/query_handler.js').handleQuery(
      {
        actorId: 'U-1',
        role: 'patient',
        hospitalId: null,
        patientId,
        purpose: null,
        consentGrantId: null,
        basis: patientId ? 'SELF' : 'NONE',
        requestId: 'r',
        bodyHash: 'x',
        iss: 'medivault-api',
        aud: 'ai-vaidya',
        iat: 0,
        exp: 0,
        jti: `j-${Math.random()}`,
      },
      {
        portal: 'patient',
        query: `Is metformin safe with chronic kidney disease? ${Math.random()}`,
        patientContext: patientId ? { patient_id: patientId, included: [] } : null,
      },
    );

  it("without a patient scope, no patient's record reaches the model — not even one keyed by the user's id", async () => {
    answered.length = 0;
    await ask(null);
    const prompts = answered.join('\n');
    expect(prompts).toContain('[shared]'); // retrieval ran and reached the model
    expect(prompts).not.toMatch(/\[record-(U1|P1|P2)\]|\[clinician-only\]/);
  });

  it("scoped to P-1, only P-1's record joins the shared chunks", async () => {
    answered.length = 0;
    await ask('P-1');
    const prompts = answered.join('\n');
    expect(prompts).toContain('[record-P1]');
    expect(prompts).not.toMatch(/\[record-(U1|P2)\]|\[clinician-only\]/);
  });
});
