// AI-Vaidya — semantic_cache.js | MediVault Platform
// =====================================================
// Semantic + exact cache for general medical-knowledge answers (Roadmap A11).
//
// SAFETY (non-negotiable):
//   • Cache keys are scoped by { portal audience, corpus version }. A patient
//     answer can never be served to a clinician query or vice-versa.
//   • PHI-bearing responses are NEVER cached. The orchestrator only offers a
//     query to this cache when it needs no patient records — so cached answers
//     are derived purely from the shared, non-PHI corpus.
//   • In-memory, per-process, TTL-bounded — nothing is persisted to disk.
//
// Two-tier lookup: exact normalised-query hit first (free), then a semantic
// hit if a prior query's embedding is within `SIM_THRESHOLD` cosine distance.

const { getEmbedding, cosineSimilarity } = require('./embeddings');
const { RAG_VERSIONS } = require('../config/rag_config');

const TTL_MS = Number(process.env.AIVAIDYA_SEMCACHE_TTL_MS || 30 * 60 * 1000); // 30 min
const MAX_ENTRIES = Number(process.env.AIVAIDYA_SEMCACHE_MAX || 300);
const SIM_THRESHOLD = Number(process.env.AIVAIDYA_SEMCACHE_SIM || 0.92);

// entries: Map<scopeKey, Array<{ qNorm, embedding, result, cachedAt }>>
const store = new Map();

function scopeKey(audienceKey) {
  return `${audienceKey}|${RAG_VERSIONS.corpusVersion}`;
}

function normalizeQuery(q) {
  return (q || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function isFresh(entry) {
  return Date.now() - entry.cachedAt <= TTL_MS;
}

/**
 * Look up a cached answer for a general-knowledge query.
 * @param {string} query
 * @param {string} audienceKey - stable per-audience scope (e.g. portal id)
 * @returns {Promise<{ result: object, via: 'exact'|'semantic' }|null>}
 */
async function get(query, audienceKey) {
  const bucket = store.get(scopeKey(audienceKey));
  if (!bucket || bucket.length === 0) return null;

  const qNorm = normalizeQuery(query);

  // Tier 1: exact normalised match (no embedding needed).
  const exact = bucket.find(e => e.qNorm === qNorm && isFresh(e));
  if (exact) return { result: exact.result, via: 'exact' };

  // Tier 2: semantic match.
  let queryEmbedding;
  try {
    queryEmbedding = await getEmbedding(query);
  } catch {
    return null;
  }

  let best = null;
  let bestSim = 0;
  for (const e of bucket) {
    if (!isFresh(e) || !e.embedding) continue;
    const sim = cosineSimilarity(queryEmbedding, e.embedding);
    if (sim > bestSim) { bestSim = sim; best = e; }
  }

  if (best && bestSim >= SIM_THRESHOLD) {
    return { result: best.result, via: 'semantic' };
  }
  return null;
}

/**
 * Store a general-knowledge answer. Caller MUST guarantee the result contains
 * no PHI (i.e. the query needed no patient records).
 * @param {string} query
 * @param {string} audienceKey
 * @param {object} result
 */
async function set(query, audienceKey, result) {
  const key = scopeKey(audienceKey);
  let bucket = store.get(key);
  if (!bucket) { bucket = []; store.set(key, bucket); }

  let embedding = null;
  try { embedding = await getEmbedding(query); } catch { /* exact-only entry */ }

  bucket.push({
    qNorm: normalizeQuery(query),
    embedding,
    result,
    cachedAt: Date.now(),
  });

  // Evict oldest across all buckets when over capacity.
  let total = 0;
  for (const b of store.values()) total += b.length;
  while (total > MAX_ENTRIES) {
    let oldestBucket = null, oldestIdx = -1, oldestAt = Infinity;
    for (const b of store.values()) {
      b.forEach((e, i) => { if (e.cachedAt < oldestAt) { oldestAt = e.cachedAt; oldestBucket = b; oldestIdx = i; } });
    }
    if (oldestBucket) { oldestBucket.splice(oldestIdx, 1); total--; } else break;
  }
}

/** Clear the whole cache (used by eval / tests). */
function clear() { store.clear(); }

/** Stats for observability. */
function stats() {
  let total = 0;
  for (const b of store.values()) total += b.length;
  return { buckets: store.size, entries: total, ttlMs: TTL_MS, simThreshold: SIM_THRESHOLD };
}

module.exports = { get, set, clear, stats };
