// @ts-check
// AI-Vaidya — vector_store.js | MediVault Platform
// ==================================================
// The local chunk store (JSON at VECTOR_DB_PATH/store.json) and its searches.
//
// Two modes (Phase 11.12, AI-12):
//   • service — `startWorker()` at boot: a worker thread reads the store asynchronously and
//     answers every search (dense, sparse, by id), so a full-corpus scan never blocks the
//     event loop and the service holds a single copy of the corpus. If the worker cannot
//     load or answer, searches throw SearchUnavailableError and the answer says retrieval
//     was unavailable (never a silent empty result).
//   • in-process — CLI tools (ingest, RAPTOR/graph builds, evals) and tests without a
//     worker: the store is read on first use and scanned in-process. Only these mutate it.
// Both modes use the same filters and ranking (rag/search_core.js).

const fs = require('fs');
const path = require('path');
const { Worker } = require('node:worker_threads');
const { getEmbedding } = require('./embeddings');
const core = require('./search_core');

/** @typedef {import('./search_core').Chunk} Chunk */
/** @typedef {import('./search_core').SearchFilter} SearchFilter */
/** @typedef {import('./search_core').Hit} Hit */

const STORE_PATH = require('../config/paths').VECTOR_DB_DIR;
const STORE_FILE = path.join(STORE_PATH, 'store.json');
/** A search the worker has not answered in this time is failed (the request has a deadline). */
const SEARCH_TIMEOUT_MS = () => Number(process.env.AIVAIDYA_SEARCH_TIMEOUT_MS) || 5_000;

class SearchUnavailableError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = 'SearchUnavailableError';
  }
}

class VectorStore {
  /** @param {{ file?: string }} [opts] the store file (default VECTOR_DB_PATH/store.json) */
  constructor({ file = STORE_FILE } = {}) {
    this.file = file;
    /** @type {Chunk[]} in-process mode only */
    this.documents = [];
    this._loaded = false;
    /** @type {Worker | null} */
    this._worker = null;
    /** @type {Promise<void> | null} */
    this._ready = null;
    /** Service mode: every search goes to a worker (restarted if it exits), never in-process. */
    this._serviceMode = false;
    /** @type {number | null} chunks the worker loaded; null until a load succeeded */
    this._workerCount = null;
    this._seq = 0;
    /** @type {Map<number, { resolve: (hits: Hit[]) => void, reject: (err: Error) => void, timer: ReturnType<typeof setTimeout> }>} */
    this._pending = new Map();
  }

  /** In-process mode: read the store on first use (CLI tools; never in the service). */
  _ensureLoaded() {
    if (this._loaded || this._serviceMode) return;
    this._loaded = true;
    try {
      if (fs.existsSync(this.file)) this.documents = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch (_) {
      this.documents = [];
    }
  }

  /** Persist the in-process store (CLI tools). */
  _persist() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.documents), 'utf8');
    } catch (err) {
      console.warn('[vector_store] Persist failed:', /** @type {Error} */ (err).message);
    }
  }

  /**
   * Service mode: start the search worker and wait until it has loaded the store. Resolves
   * with the chunk count; rejects when the store exists but cannot be read.
   * @returns {Promise<number>}
   */
  async startWorker() {
    this._serviceMode = true;
    if (!this._ready) this._ready = this._spawn();
    try {
      await this._ready;
    } catch (err) {
      this._ready = null; // the next search tries again
      throw err;
    }
    return this._workerCount ?? 0;
  }

  /** @returns {Promise<void>} */
  _spawn() {
    return new Promise((resolve, reject) => {
      const worker = new Worker(path.join(__dirname, 'search_worker.js'));
      this._worker = worker;
      worker.unref();
      const onLoad = (/** @type {any} */ msg) => {
        if (msg?.type === 'loaded') {
          this._workerCount = msg.count;
          worker.off('message', onLoad);
          worker.on('message', (m) => this._onMessage(m));
          resolve();
        } else if (msg?.type === 'load_failed') {
          worker.off('message', onLoad);
          this._fail(new SearchUnavailableError(`the knowledge store could not be read (${msg.reason})`));
          void worker.terminate();
          reject(new SearchUnavailableError('the knowledge store could not be read'));
        }
      };
      worker.on('message', onLoad);
      worker.once('error', (err) => {
        this._fail(new SearchUnavailableError(`search worker failed: ${err.name}`));
        reject(err);
      });
      worker.once('exit', () => {
        if (this._worker === worker) this._worker = null;
        // The next search starts a fresh worker; anything in flight is failed now.
        this._ready = null;
        this._fail(new SearchUnavailableError('search worker exited'));
      });
      worker.postMessage({ type: 'load', file: this.file });
    });
  }

  /** @param {any} msg */
  _onMessage(msg) {
    const p = this._pending.get(msg?.id);
    if (!p) return;
    this._pending.delete(msg.id);
    clearTimeout(p.timer);
    if (msg.type === 'result') p.resolve(msg.hits);
    else p.reject(new SearchUnavailableError(`search failed in the worker (${msg.reason})`));
  }

  /** @param {Error} err */
  _fail(err) {
    for (const [id, p] of this._pending) {
      clearTimeout(p.timer);
      p.reject(err);
      this._pending.delete(id);
    }
  }

  /** Stops the worker (tests, shutdown). */
  async stopWorker() {
    const w = this._worker;
    this._worker = null;
    this._ready = null;
    this._serviceMode = false;
    this._workerCount = null;
    if (w) await w.terminate();
  }

  get usesWorker() {
    return this._serviceMode;
  }

  /** True only when the store is known to hold no chunks (a failed load is not "empty"). */
  isKnownEmpty() {
    return this._serviceMode ? this._workerCount === 0 : this.count() === 0;
  }

  /**
   * @param {'dense' | 'sparse' | 'ids'} kind
   * @param {unknown[]} args
   * @returns {Promise<Hit[]>}
   */
  async _ask(kind, args) {
    if (!this._ready) this._ready = this._spawn();
    try {
      await this._ready;
    } catch {
      this._ready = null;
      throw new SearchUnavailableError('the knowledge store could not be loaded');
    }
    const worker = this._worker;
    if (!worker) throw new SearchUnavailableError('search worker is not running');
    const id = ++this._seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this._pending.delete(id);
        reject(new SearchUnavailableError('search timed out'));
      }, SEARCH_TIMEOUT_MS());
      this._pending.set(id, { resolve, reject, timer });
      worker.postMessage({ type: 'search', id, kind, args });
    });
  }

  /**
   * Add documents (CLI ingest, in-process mode). Embeds `embed_text` (context prefix +
   * content, Roadmap A2) when present so the vector carries the chunk's situating context.
   * @param {Array<{ content: string, embed_text?: string, metadata?: Record<string, any> }>} docs
   */
  async addDocuments(docs) {
    this._ensureLoaded();
    for (const doc of docs) {
      // strict: never persist a local-fallback vector alongside remote-provider
      // vectors — a mixed-dimension index silently breaks retrieval.
      const embedding = await getEmbedding(doc.embed_text || doc.content, { strict: true });
      const id = `doc_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      this.documents.push({
        id,
        content: doc.content,
        embed_text: doc.embed_text || doc.content,
        embedding,
        metadata: doc.metadata || {},
      });
    }
    this._persist();
  }

  /**
   * Remove all documents (idempotent re-ingestion / --reset). Preserves any
   * patient_record chunks by default so a corpus rebuild never drops PHI.
   */
  clear({ keepPatientRecords = true } = {}) {
    this._ensureLoaded();
    this.documents = keepPatientRecords ? this.documents.filter((d) => d.metadata?.doc_type === 'patient_record') : [];
    this._persist();
  }

  /**
   * Dense search (cosine + concept boost), in the worker when one is running.
   * @param {number[]} queryEmbedding
   * @param {number} topK
   * @param {SearchFilter} [filter]
   * @returns {Promise<Hit[]>}
   */
  async denseSearch(queryEmbedding, topK = 5, filter = {}) {
    if (this.usesWorker) return this._ask('dense', [queryEmbedding, topK, filter]);
    this._ensureLoaded();
    return core.denseSearch(this.documents, queryEmbedding, topK, filter);
  }

  /**
   * Sparse (BM25-style) search, in the worker when one is running.
   * @param {string} query
   * @param {number} topK
   * @param {SearchFilter} [filter]
   * @returns {Promise<Hit[]>}
   */
  async sparseSearch(query, topK = 20, filter = {}) {
    if (this.usesWorker) return this._ask('sparse', [query, topK, filter]);
    this._ensureLoaded();
    return core.sparseSearch(this.documents, query, topK, filter);
  }

  /**
   * Chunks by id (graph-guided retrieval), with the same audience/PHI filters so GraphRAG
   * can never bypass portal policy (A12).
   * @param {Iterable<string>} ids
   * @param {SearchFilter} [filter]
   * @returns {Promise<Array<{ id: string, content: string, metadata: Record<string, any> }>>}
   */
  async getByIds(ids, filter = {}) {
    const list = [...ids];
    if (this.usesWorker) return this._ask('ids', [list, 0, filter]);
    this._ensureLoaded();
    const idSet = new Set(list);
    return core
      .applyFilters(
        this.documents.filter((d) => idSet.has(d.id)),
        filter,
      )
      .map((d) => ({ id: d.id, content: d.content, metadata: d.metadata }));
  }

  /**
   * Apply metadata filters shared by dense and sparse retrieval (rag/search_core.js).
   * @param {Chunk[]} docs
   * @param {SearchFilter} [filter]
   */
  applyFilters(docs, filter = {}) {
    return core.applyFilters(docs, filter);
  }

  /**
   * Remove all documents of a given doc_type (e.g. rebuild RAPTOR summaries
   * idempotently). Returns the number removed.
   * @param {string} docType
   */
  removeByDocType(docType) {
    this._ensureLoaded();
    const before = this.documents.length;
    this.documents = this.documents.filter((d) => d.metadata?.doc_type !== docType);
    const removed = before - this.documents.length;
    if (removed) this._persist();
    return removed;
  }

  /**
   * Delete all documents for a specific patient (for consent revocation).
   * @param {string} patientId
   */
  deleteByPatient(patientId) {
    this._ensureLoaded();
    const before = this.documents.length;
    this.documents = this.documents.filter((d) => d.metadata.patient_id !== patientId);
    if (this.documents.length !== before) this._persist();
  }

  /** Number of chunks (in service mode, what the worker loaded; 0 before a load succeeded). */
  count() {
    if (this.usesWorker) return this._workerCount ?? 0;
    this._ensureLoaded();
    return this.documents.length;
  }
}

// Singleton instance shared across the app
const vectorStore = new VectorStore();

module.exports = { VectorStore, vectorStore, SearchUnavailableError };
