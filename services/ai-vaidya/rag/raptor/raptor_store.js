// AI-Vaidya — raptor_store.js | MediVault Platform
// ==================================================
// Loader + retrieval for the RAPTOR summary index (Roadmap A8), kept SEPARATE
// from the leaf index so summaries never displace precise leaf chunks for
// specific queries. The retriever fuses these in only for broad/overview queries
// (see isBroadQuery), giving "the right level of abstraction" per query.

const fs = require('fs');
const path = require('path');
const { getEmbedding, cosineSimilarity } = require('../embeddings');

const FILE = path.join(require('../../config/paths').VECTOR_DB_DIR, 'raptor_summaries.json');

let _docs = null;
let _loaded = false;

function load() {
  if (_loaded) return _docs;
  _loaded = true;
  try {
    if (fs.existsSync(FILE)) _docs = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  } catch (_) { _docs = null; }
  return _docs;
}

/** Service boot (Phase 11.12, AI-12): read the summaries asynchronously before the first request. */
async function preload() {
  if (_loaded) return;
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed file under VECTOR_DB_DIR, never user input
    _docs = JSON.parse(await fs.promises.readFile(FILE, 'utf8'));
  } catch (_) { _docs = null; }
  _loaded = true;
}

function isAvailable() {
  const d = load();
  return Array.isArray(d) && d.length > 0;
}

// Heuristic: does the query want an OVERVIEW rather than a specific fact?
// Deliberately narrow — "what is"/"explain" are excluded because they dominate
// specific factual queries and would wrongly pull summaries into precise lookups.
const BROAD_RE = /\b(overview|summary|summarise|summarize|in general|generally|tell me about|basics of|introduction to|give me a brief|broadly)\b/i;
function isBroadQuery(query) {
  if (BROAD_RE.test(query)) return true;
  // Very short conceptual queries (<= 3 tokens, e.g. "diabetes overview") read as broad.
  return query.trim().split(/\s+/).length <= 3;
}

/**
 * Retrieve summary nodes for a query, audience-filtered (A12).
 * @returns {Promise<Array>} scored summary chunks
 */
async function search(query, topK = 3, filter = {}) {
  const docs = load();
  if (!isAvailable()) return [];

  const audiences = Array.isArray(filter.audiences) ? filter.audiences : null;
  const candidates = audiences
    ? docs.filter(d => audiences.includes(d.metadata.audience || 'both'))
    : docs;
  if (candidates.length === 0) return [];

  let qEmb;
  try { qEmb = await getEmbedding(query); } catch { return []; }

  const scored = candidates.map(d => ({
    id: d.id,
    content: d.content,
    metadata: d.metadata,
    score: cosineSimilarity(qEmb, d.embedding),
  }));
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, topK);
}

module.exports = { load, preload, isAvailable, isBroadQuery, search };
