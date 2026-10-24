// @ts-check
// AI-Vaidya — search_core.js | MediVault Platform
// ==================================================
// The corpus scans of retrieval, as pure functions over a list of chunks: the metadata
// filters (audience allow-list, patient scope, doc type — the portal-policy boundary,
// Roadmap A12), dense ranking (cosine + concept boost) and sparse ranking (BM25-style).
// They run in the search worker (rag/search_worker.js) so a full scan never blocks the
// service's event loop (Phase 11.12, AI-12); CLI tools call them in-process.

/**
 * @typedef {{ id: string, content: string, embed_text?: string, embedding?: number[],
 *   metadata: Record<string, any> }} Chunk
 * @typedef {{ patient_id?: string | null, doc_type?: string | null, audiences?: string[],
 *   concepts?: string[] }} SearchFilter
 * @typedef {{ id: string, content: string, metadata: Record<string, any>, score: number }} Hit
 */

/**
 * Metadata filters shared by every retrieval path. Fail closed on audience: with an
 * allow-list, a chunk must carry an audience in it (untagged chunks count as 'both').
 * Without a patient scope no patient's chunk passes; with one, only that patient's.
 * @param {Chunk[]} docs
 * @param {SearchFilter} [filter]
 * @returns {Chunk[]}
 */
function applyFilters(docs, filter = {}) {
  let candidates = docs;
  const audiences = filter.audiences;
  if (Array.isArray(audiences) && audiences.length) {
    candidates = candidates.filter((d) => audiences.includes(d.metadata.audience || 'both'));
  }
  if (filter.patient_id) {
    candidates = candidates.filter((d) => !d.metadata.patient_id || d.metadata.patient_id === filter.patient_id);
  } else {
    candidates = candidates.filter((d) => !d.metadata.patient_id);
  }
  if (filter.doc_type) {
    candidates = candidates.filter((d) => !d.metadata.doc_type || d.metadata.doc_type === filter.doc_type);
  }
  return candidates;
}

/**
 * @param {ArrayLike<number>} a
 * @param {ArrayLike<number>} b
 */
function cosineSimilarity(a, b) {
  if (a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

/** @param {Chunk} d @param {number} score @returns {Hit} */
const hit = (d, score) => ({ id: d.id, content: d.content, metadata: d.metadata, score });

/**
 * Dense ranking. Concept overlap (Roadmap A3) adds a small deterministic boost so exact
 * clinical-concept matches outrank fuzzy vector neighbours.
 * @param {Chunk[]} docs
 * @param {number[]} queryEmbedding
 * @param {number} topK
 * @param {SearchFilter} [filter]
 * @returns {Hit[]}
 */
function denseSearch(docs, queryEmbedding, topK = 5, filter = {}) {
  const queryConcepts = filter.concepts || [];
  const scored = applyFilters(docs, filter).map((doc) => {
    let score = doc.embedding ? cosineSimilarity(queryEmbedding, doc.embedding) : 0;
    if (queryConcepts.length && Array.isArray(doc.metadata.concepts)) {
      const overlap = doc.metadata.concepts.filter((/** @type {string} */ c) => queryConcepts.includes(c)).length;
      if (overlap) score += 0.05 * overlap;
    }
    return hit(doc, score);
  });
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, topK);
}

/** Term counts per chunk, computed once per loaded chunk (the text never changes). */
const termCache = new WeakMap();
/** @param {Chunk} doc @returns {{ freq: Map<string, number>, len: number }} */
function termsOf(doc) {
  let t = termCache.get(doc);
  if (!t) {
    const words = (doc.embed_text || doc.content || '').toLowerCase().split(/\W+/);
    /** @type {Map<string, number>} */
    const freq = new Map();
    for (const w of words) freq.set(w, (freq.get(w) || 0) + 1);
    t = { freq, len: words.length || 1 };
    termCache.set(doc, t);
  }
  return t;
}

/**
 * Sparse (BM25-style) ranking against content plus the chunk's context prefix / heading
 * path (`embed_text`), so heading terms count even when absent from the chunk body.
 * @param {Chunk[]} docs
 * @param {string} query
 * @param {number} topK
 * @param {SearchFilter} [filter]
 * @returns {Hit[]}
 */
function sparseSearch(docs, query, topK = 20, filter = {}) {
  const queryTerms = query.toLowerCase().split(/\W+/).filter((w) => w.length > 2);
  if (queryTerms.length === 0) return [];
  const k1 = 1.5;
  const b = 0.75;
  const avgDocLen = 200;
  const scored = [];
  for (const doc of applyFilters(docs, filter)) {
    const { freq, len } = termsOf(doc);
    let score = 0;
    for (const term of queryTerms) {
      const tf = freq.get(term) || 0;
      if (tf > 0) {
        const idf = Math.log(1 + 1 / (tf + 0.5));
        score += (idf * (tf * (k1 + 1))) / (tf + k1 * (1 - b + (b * len) / avgDocLen));
      }
    }
    if (score > 0) scored.push(hit(doc, score));
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, topK);
}

module.exports = { applyFilters, cosineSimilarity, denseSearch, sparseSearch };
