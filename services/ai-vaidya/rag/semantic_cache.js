// AI-Vaidya — semantic_cache.js | MediVault Platform
// =====================================================
// Semantic + exact cache for general medical-knowledge answers (Roadmap A11).
//
// SAFETY (non-negotiable):
//   • Cache keys are scoped by { portal audience, actor, corpus version } (Phase 11.3): an
//     answer is only ever served back to the user it was made for, never across users or
//     portals. Looked up only after the API's authorisation and consent.
//   • PHI-bearing responses are NEVER cached. The orchestrator only offers a
//     query to this cache when it needs no patient records — so cached answers
//     are derived purely from the shared, non-PHI corpus.
//   • TTL-bounded. The in-memory tiers are per-process; the optional Redis
//     exact tier is shared across instances but holds only PHI-free answers.
//
// Tiers (Roadmap A11):
//   1. Redis exact match (if REDIS_URL set) — O(1), shared across instances;
//      health Q&A repeats a lot, so this removes most LLM calls fleet-wide.
//   2. In-process exact match — same-process fast path / Redis-absent fallback.
//   3. In-process semantic match — cosine ≥ SIM_THRESHOLD to a prior query.

const crypto = require('crypto');
const { getEmbedding, cosineSimilarity } = require('./embeddings');
const { RAG_VERSIONS } = require('../config/rag_config');

const TTL_MS = Number(process.env.AIVAIDYA_SEMCACHE_TTL_MS || 30 * 60 * 1000); // 30 min
const MAX_ENTRIES = Number(process.env.AIVAIDYA_SEMCACHE_MAX || 300);
const SIM_THRESHOLD = Number(process.env.AIVAIDYA_SEMCACHE_SIM || 0.92);

// entries: Map<scopeKey, Array<{ qNorm, embedding, result, cachedAt }>>
const store = new Map();

// ─── Optional Redis exact-tier (lazy, guarded) ────────────────────────────────
let _redis = null;
let _redisTried = false;

function redis() {
  if (_redisTried) return _redis;
  _redisTried = true;
  if (!process.env.REDIS_URL) return null;
  try {
    const Redis = require('ioredis'); // optional dependency
    _redis = new Redis(process.env.REDIS_URL, {
      // Queue commands until the connection is ready (so the first set/get after
      // startup isn't dropped), but fail fast if Redis stays unreachable.
      maxRetriesPerRequest: 2,
      connectTimeout: 3000,
    });
    _redis.on('error', () => { /* swallow — cache is best-effort */ });
  } catch (_) {
    _redis = null; // ioredis not installed → in-memory only
  }
  return _redis;
}

function redisKey(audienceKey, actorId, qNorm) {
  const h = crypto.createHash('sha256').update(qNorm).digest('hex');
  return `aivaidya:sc:${scopeKey(audienceKey, actorId)}:e:${h}`;
}

/** Audience, actor (hashed: no user id in a cache key) and corpus version. */
function scopeKey(audienceKey, actorId) {
  const actor = crypto.createHash('sha256').update(String(actorId || '')).digest('hex').slice(0, 32);
  return `${audienceKey}|${actor}|${RAG_VERSIONS.corpusVersion}`;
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
 * @param {string} actorId     - the user asking: entries are theirs alone
 * @returns {Promise<{ result: object, via: 'exact'|'semantic' }|null>}
 */
async function get(query, audienceKey, actorId) {
  if (!actorId) return null;
  const qNorm = normalizeQuery(query);

  // Tier 1: Redis exact match (shared across instances).
  const rc = redis();
  if (rc) {
    try {
      const raw = await rc.get(redisKey(audienceKey, actorId, qNorm));
      if (raw) return { result: JSON.parse(raw), via: 'exact-redis' };
    } catch (_) { /* fall through to in-memory */ }
  }

  const bucket = store.get(scopeKey(audienceKey, actorId));
  if (!bucket || bucket.length === 0) return null;

  // Tier 2: in-process exact match (no embedding needed).
  const exact = bucket.find(e => e.qNorm === qNorm && isFresh(e));
  if (exact) return { result: exact.result, via: 'exact' };

  // Tier 3: in-process semantic match.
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
 * @param {string} actorId
 */
async function set(query, audienceKey, result, actorId) {
  if (!actorId) return;
  const qNorm = normalizeQuery(query);

  // Shared Redis exact tier (best-effort, TTL). PHI-free by caller contract.
  const rc = redis();
  if (rc) {
    try {
      await rc.set(redisKey(audienceKey, actorId, qNorm), JSON.stringify(result), 'PX', TTL_MS);
    } catch (_) { /* best-effort */ }
  }

  const key = scopeKey(audienceKey, actorId);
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

/** Clear the in-process cache (Redis keys expire via TTL). */
function clear() { store.clear(); }

/** Stats for observability. */
function stats() {
  let total = 0;
  for (const b of store.values()) total += b.length;
  return {
    backend: redis() ? 'redis+memory' : 'memory',
    buckets: store.size, entries: total, ttlMs: TTL_MS, simThreshold: SIM_THRESHOLD,
  };
}

/** Close the Redis connection (graceful shutdown / tests). */
function close() { if (_redis) { try { _redis.disconnect(); } catch (err) { console.warn('[SemanticCache] disconnect failed:', err.message); } _redis = null; _redisTried = false; } }

module.exports = { get, set, clear, stats, close };
