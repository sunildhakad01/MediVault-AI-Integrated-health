// AI-Vaidya — vector_store.js | MediVault Platform
// ==================================================
// In-memory vector store with JSON persistence.
// Uses cosine similarity for ranking.
// Persists to JSON file at VECTOR_DB_PATH.

const fs = require('fs');
const path = require('path');
const { getEmbedding, cosineSimilarity } = require('./embeddings');

const STORE_PATH = process.env.VECTOR_DB_PATH || './ai_vaidya/vector_store';
const STORE_FILE = path.join(STORE_PATH, 'store.json');

class VectorStore {
  constructor() {
    this.documents = []; // [{ id, content, embedding, metadata }]
    this._loaded = false;
  }

  /**
   * Load persisted store from disk (called lazily on first use).
   */
  _ensureLoaded() {
    if (this._loaded) return;
    this._loaded = true;
    try {
      if (fs.existsSync(STORE_FILE)) {
        const raw = fs.readFileSync(STORE_FILE, 'utf8');
        this.documents = JSON.parse(raw);
      }
    } catch (_) {
      this.documents = [];
    }
  }

  /**
   * Persist current store to disk (async, best-effort).
   */
  _persist() {
    try {
      fs.mkdirSync(STORE_PATH, { recursive: true });
      fs.writeFileSync(STORE_FILE, JSON.stringify(this.documents), 'utf8');
    } catch (err) {
      console.warn('[vector_store] Persist failed:', err.message);
    }
  }

  /**
   * Add documents to the store.
   * Embeds `embed_text` (context prefix + content, Roadmap A2) when present so
   * the vector carries the chunk's situating context; falls back to `content`.
   * @param {Array<{ content: string, embed_text?: string, metadata: object }>} docs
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
    this.documents = keepPatientRecords
      ? this.documents.filter(d => d.metadata?.doc_type === 'patient_record')
      : [];
    this._persist();
  }

  /**
   * Search by embedding similarity.
   * @param {number[]} queryEmbedding
   * @param {number} topK
   * @param {object} filter - { patient_id?, doc_type?, portal_id? }
   * @returns {Array<{ id, content, metadata, score }>}
   */
  search(queryEmbedding, topK = 5, filter = {}) {
    this._ensureLoaded();
    const candidates = this.applyFilters(this.documents, filter);

    // Score and rank. Concept overlap (Roadmap A3) gives a small deterministic
    // boost so exact clinical-concept matches outrank fuzzy vector neighbours.
    const queryConcepts = filter.concepts || [];
    const scored = candidates.map(doc => {
      let score = cosineSimilarity(queryEmbedding, doc.embedding);
      if (queryConcepts.length && Array.isArray(doc.metadata.concepts)) {
        const overlap = doc.metadata.concepts.filter(c => queryConcepts.includes(c)).length;
        if (overlap) score += 0.05 * overlap;
      }
      return { id: doc.id, content: doc.content, metadata: doc.metadata, score };
    });

    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, topK);
  }

  /**
   * Apply metadata filters shared by dense and sparse retrieval.
   * The `audience` filter is the hard portal-policy boundary (Roadmap A12):
   * a chunk whose audience is not in the caller's allow-list is never returned.
   * @param {Array} docs
   * @param {object} filter - { patient_id?, doc_type?, audiences?: string[] }
   */
  applyFilters(docs, filter = {}) {
    let candidates = docs;

    // AUDIENCE (fail-closed): if audiences is provided, a chunk must carry an
    // audience tag that is in the allow-list. Untagged chunks are treated as
    // 'both' for backward-compat with any legacy records.
    if (Array.isArray(filter.audiences) && filter.audiences.length) {
      candidates = candidates.filter(d => {
        const a = d.metadata.audience || 'both';
        return filter.audiences.includes(a);
      });
    }

    // PHI scoping: only ever surface a patient's own records to that patient's
    // context; shared-corpus chunks (no patient_id) always pass.
    if (filter.patient_id) {
      candidates = candidates.filter(d =>
        !d.metadata.patient_id || d.metadata.patient_id === filter.patient_id
      );
    } else {
      // No patient scope requested → never leak any patient_record PHI.
      candidates = candidates.filter(d => !d.metadata.patient_id);
    }

    if (filter.doc_type) {
      candidates = candidates.filter(d =>
        !d.metadata.doc_type || d.metadata.doc_type === filter.doc_type
      );
    }
    return candidates;
  }

  /**
   * Remove all documents of a given doc_type (e.g. rebuild RAPTOR summaries
   * idempotently). Returns the number removed.
   */
  removeByDocType(docType) {
    this._ensureLoaded();
    const before = this.documents.length;
    this.documents = this.documents.filter(d => d.metadata?.doc_type !== docType);
    const removed = before - this.documents.length;
    if (removed) this._persist();
    return removed;
  }

  /**
   * Delete all documents for a specific patient (for consent revocation).
   */
  deleteByPatient(patientId) {
    this._ensureLoaded();
    const before = this.documents.length;
    this.documents = this.documents.filter(d => d.metadata.patient_id !== patientId);
    if (this.documents.length !== before) this._persist();
  }

  /**
   * Fetch documents by id (for graph-guided retrieval), applying the same
   * audience/PHI filters so GraphRAG can never bypass portal policy (A12).
   */
  getByIds(ids, filter = {}) {
    this._ensureLoaded();
    const idSet = ids instanceof Set ? ids : new Set(ids);
    const docs = this.documents.filter(d => idSet.has(d.id));
    return this.applyFilters(docs, filter).map(d => ({
      id: d.id, content: d.content, metadata: d.metadata,
    }));
  }

  /**
   * Get total document count.
   */
  count() {
    this._ensureLoaded();
    return this.documents.length;
  }
}

// Singleton instance shared across the app
const vectorStore = new VectorStore();

module.exports = { VectorStore, vectorStore };
