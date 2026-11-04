// Phase 11.12 (AI-12): retrieval off the event loop. In the service, a worker thread reads the
// chunk store asynchronously and answers every corpus scan, with exactly the filters and
// ranking of in-process search; the event loop stays free while it scans; a store that
// cannot be read, or a worker that dies, makes retrieval report itself unavailable instead
// of returning an empty "nothing relevant". No request reads a file synchronously.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import fs, { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const DIM = 64;
const vec = (seed: number) => Array.from({ length: DIM }, (_, i) => Math.sin(seed * 1.7 + i * 0.31));
const dir = mkdtempSync(join(tmpdir(), 'mv-ai-search-'));

interface Chunk {
  id: string;
  content: string;
  embed_text: string;
  embedding: number[];
  metadata: Record<string, unknown>;
}
const chunk = (i: number, metadata: Record<string, unknown>, text?: string): Chunk => {
  const content = text ?? `Chunk ${i} on dengue fever, hydration and warning signs ${i % 7}.`;
  return { id: `c${i}`, content, embed_text: content, embedding: vec(i), metadata };
};
const AUDIENCES = ['patient', 'clinician', 'both', undefined];
const small: Chunk[] = Array.from({ length: 120 }, (_, i) =>
  chunk(i, {
    ...(AUDIENCES[i % 4] && { audience: AUDIENCES[i % 4] }),
    ...(i % 10 === 3 && { patient_id: 'P-1', doc_type: 'patient_record' }),
    ...(i % 10 === 7 && { patient_id: 'P-2', doc_type: 'patient_record' }),
    concepts: i % 5 === 0 ? ['dengue'] : [],
  }),
);
const write = (name: string, body: string) => {
  const file = join(dir, name);
  writeFileSync(file, body);
  return file;
};

let VectorStore: new (o?: { file?: string }) => {
  startWorker(): Promise<number>;
  stopWorker(): Promise<void>;
  denseSearch(q: number[], k: number, f?: object): Promise<Array<{ id: string; score: number }>>;
  sparseSearch(q: string, k: number, f?: object): Promise<Array<{ id: string; score: number }>>;
  getByIds(ids: string[], f?: object): Promise<Array<{ id: string }>>;
  count(): number;
  isKnownEmpty(): boolean;
  _worker: { terminate(): Promise<number> } | null;
};
const stores: Array<InstanceType<typeof VectorStore>> = [];
const open = (file: string) => {
  const s = new VectorStore({ file });
  stores.push(s);
  return s;
};

beforeAll(() => {
  process.env.VECTOR_DB_PATH = dir;
  process.env.AIVAIDYA_EMBED_PROVIDER = 'local';
  process.env.AIVAIDYA_EMBED_DISK_CACHE = 'false';
  ({ VectorStore } = require('../../rag/vector_store.js'));
});
afterEach(() => vi.restoreAllMocks());
afterAll(async () => {
  for (const s of stores) await s.stopWorker();
  fs.rmSync(dir, { recursive: true, force: true });
});

const FILTERS = [
  {},
  { audiences: ['patient', 'both'] },
  { audiences: ['clinician'] },
  { audiences: ['patient', 'both'], patient_id: 'P-1' },
  { patient_id: 'P-2', doc_type: 'patient_record' },
  { audiences: ['patient', 'both'], concepts: ['dengue'] },
];

describe('the search worker answers exactly as in-process search', () => {
  it('dense, sparse and by-id, under every filter (audience allow-list, patient scope, doc type)', async () => {
    const file = write('small.json', JSON.stringify(small));
    const worker = open(file);
    const inProcess = open(file);
    expect(await worker.startWorker()).toBe(120);
    for (const f of FILTERS) {
      const q = vec(42);
      expect(await worker.denseSearch(q, 10, f)).toEqual(await inProcess.denseSearch(q, 10, f));
      expect(await worker.sparseSearch('dengue warning signs hydration', 10, f)).toEqual(
        await inProcess.sparseSearch('dengue warning signs hydration', 10, f),
      );
      const ids = small.map((c) => c.id);
      expect(await worker.getByIds(ids, f)).toEqual(await inProcess.getByIds(ids, f));
    }
    // The boundary itself: no other patient's chunk, no chunk outside the audience.
    const scoped = await worker.denseSearch(vec(3), 200, { audiences: ['patient', 'both'], patient_id: 'P-1' });
    const byId = new Map(small.map((c) => [c.id, c]));
    const meta = (id: string) => byId.get(id)?.metadata ?? {};
    expect(scoped.length).toBeGreaterThan(0);
    for (const h of scoped) {
      const m = meta(h.id);
      expect([undefined, 'P-1']).toContain(m.patient_id);
      expect(['patient', 'both', undefined]).toContain(m.audience);
    }
    expect((await worker.sparseSearch('dengue', 200, {})).some((h) => meta(h.id).patient_id)).toBe(false);
  });
});

describe('the event loop stays free', () => {
  it('a full scan of a large corpus runs in the worker: timers keep firing, the main thread never scans', async () => {
    const big = Array.from({ length: 12_000 }, (_, i) => ({
      ...chunk(i, { audience: 'both' }),
      embedding: Array.from({ length: 384 }, (_, j) => Math.sin(i + j)),
    }));
    const file = write('big.json', JSON.stringify(big));
    const core = require('../../rag/search_core.js');
    const readSync = vi.spyOn(fs, 'readFileSync');
    const worker = open(file);
    expect(await worker.startWorker()).toBe(12_000);
    const dense = vi.spyOn(core, 'denseSearch');
    const sparse = vi.spyOn(core, 'sparseSearch');

    let ticks = 0;
    let maxGap = 0;
    let last = performance.now();
    const t = setInterval(() => {
      const now = performance.now();
      maxGap = Math.max(maxGap, now - last);
      last = now;
      ticks++;
    }, 1);
    const q = Array.from({ length: 384 }, (_, j) => Math.cos(j));
    const started = performance.now();
    for (let i = 0; i < 4; i++) {
      await worker.denseSearch(q, 20, { audiences: ['both'] });
      await worker.sparseSearch('dengue fever hydration warning', 20, { audiences: ['both'] });
    }
    const workerMs = performance.now() - started;
    clearInterval(t);

    expect(dense).not.toHaveBeenCalled();
    expect(sparse).not.toHaveBeenCalled();
    expect(readSync.mock.calls.filter(([p]) => String(p).endsWith('big.json'))).toEqual([]);
    // The same scans in-process hold the thread for their whole duration; in the worker the
    // main thread kept running timers throughout.
    const inProcess = performance.now();
    const docs = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (let i = 0; i < 4; i++) {
      core.denseSearch(docs, q, 20, { audiences: ['both'] });
      core.sparseSearch(docs, 'dengue fever hydration warning', 20, { audiences: ['both'] });
    }
    const blockedMs = performance.now() - inProcess;
    expect(ticks).toBeGreaterThan(workerMs / 20);
    expect(maxGap).toBeLessThan(Math.max(50, blockedMs / 2));
  }, 60_000);
});

describe('failure is reported, never an empty result', () => {
  it('a store that cannot be read: startWorker rejects and every search throws SearchUnavailableError', async () => {
    const s = open(write('corrupt.json', '{"not": json'));
    await expect(s.startWorker()).rejects.toMatchObject({ name: 'SearchUnavailableError' });
    expect(s.isKnownEmpty()).toBe(false);
    await expect(s.denseSearch(vec(1), 5)).rejects.toMatchObject({ name: 'SearchUnavailableError' });
    await expect(s.sparseSearch('dengue', 5)).rejects.toMatchObject({ name: 'SearchUnavailableError' });
  });

  it('no store yet is an empty corpus, known to be empty', async () => {
    const s = open(join(dir, 'absent.json'));
    expect(await s.startWorker()).toBe(0);
    expect(s.isKnownEmpty()).toBe(true);
  });

  it('a worker that dies fails what is in flight; the next search starts a new one', async () => {
    const s = open(write('again.json', JSON.stringify(small)));
    await s.startWorker();
    const inFlight = s.denseSearch(vec(5), 5);
    expect(s._worker).not.toBeNull();
    await s._worker?.terminate();
    await expect(inFlight).rejects.toMatchObject({ name: 'SearchUnavailableError' });
    expect((await s.denseSearch(vec(5), 5)).length).toBe(5);
  });

  it('hybrid retrieval rethrows it, so the answer says the knowledge base could not be searched', async () => {
    const { vectorStore } = require('../../rag/vector_store.js');
    const { hybridRetrieve } = require('../../rag/retriever.js');
    vi.spyOn(vectorStore, 'isKnownEmpty').mockReturnValue(false);
    vi.spyOn(vectorStore, 'denseSearch').mockRejectedValue(
      Object.assign(new Error('search worker exited'), { name: 'SearchUnavailableError' }),
    );
    vi.spyOn(vectorStore, 'sparseSearch').mockResolvedValue([]);
    await expect(hybridRetrieve('dengue warning signs', 5, undefined, { audiences: ['both'] })).rejects.toMatchObject({
      name: 'SearchUnavailableError',
    });
  });
});

describe('boot', () => {
  it('the service reads every retrieval file asynchronously before it listens; requests never read synchronously', async () => {
    writeFileSync(join(dir, 'store.json'), JSON.stringify(small));
    writeFileSync(join(dir, 'graph.json'), JSON.stringify({ nodes: {}, edges: [] }));
    writeFileSync(join(dir, 'raptor_summaries.json'), JSON.stringify([]));
    const readSync = vi.spyOn(fs, 'readFileSync');
    const { preloadRag } = require('../../rag/preload.js');
    expect(await preloadRag()).toEqual({ chunks: 120 });
    const { hybridRetrieve } = require('../../rag/retriever.js');
    process.env.AIVAIDYA_ENABLE_GRAPHRAG = 'true';
    process.env.AIVAIDYA_ENABLE_RAPTOR = 'true';
    const hits = await hybridRetrieve('dengue overview', 5, undefined, { audiences: ['patient', 'both'] });
    expect(hits.length).toBeGreaterThan(0);
    const reads = readSync.mock.calls.map(([p]) => String(p)).filter((p) => p.startsWith(dir));
    expect(reads).toEqual([]);
    await require('../../rag/vector_store.js').vectorStore.stopWorker();
  });
});
