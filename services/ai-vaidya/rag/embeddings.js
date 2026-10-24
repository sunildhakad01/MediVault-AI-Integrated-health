// AI-Vaidya — embeddings.js | MediVault Platform
// ================================================
// Text → vector embeddings for the RAG pipeline.
//
// Provider is selected via AIVAIDYA_EMBED_PROVIDER:
//   'local'       → deterministic feature-hashing vectorizer (default; no network,
//                   no API key, no quota — always available)
//   'gemini'      → Google Gemini embedding API (true semantic embeddings,
//                   gemini-embedding-001). Uses GEMINI_API_KEY. Best recall for
//                   paraphrases/synonyms; auto-falls back to 'local' on failure.
//   'huggingface' → HuggingFace Inference API (medical-domain model). Optional;
//                   auto-falls back to 'local' if the API is unreachable/401.
//
// Any remote provider auto-falls back to 'local' so the pipeline never breaks.
// NOTE: query and stored-document embeddings must share the same provider/space,
// so after changing this you MUST re-run the ingestion script:
//   node rag/knowledge_base/sources.js

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const HF_API_URL = 'https://router.huggingface.co/hf-inference/models/';
const GEMINI_EMBED_URL = 'https://generativelanguage.googleapis.com/v1beta/models';
const EMBED_MODEL = process.env.AIVAIDYA_EMBED_MODEL || 'pritamdeka/S-PubMedBert-MS-MARCO';
const GEMINI_EMBED_MODEL = process.env.AIVAIDYA_GEMINI_EMBED_MODEL || 'gemini-embedding-001';
const EMBED_PROVIDER = (process.env.AIVAIDYA_EMBED_PROVIDER || 'local').toLowerCase();
// Local GPU sentence-transformers service (no quota). See services/embedding_service.
const ST_URL = process.env.AIVAIDYA_ST_URL || 'http://127.0.0.1:8001';
// Calls made while answering a request stop at its deadline (Phase 11.12); CLI runs have none.
const { callTimeout, remainingMs } = require('../core/llm_client');
const ST_MODEL = process.env.AIVAIDYA_ST_MODEL || 'BAAI/bge-small-en-v1.5';

// Fixed dimensionality for the local feature-hashing embedding.
const LOCAL_EMBED_DIM = 384;

// In-memory embedding cache: cacheKey → number[]
const embeddingCache = new Map();

// ─── Persistent disk cache (remote providers only) ────────────────────────────
// Re-embedding on every ingest/eval/migration run is what exhausts remote API
// quotas. We persist remote-provider vectors to disk keyed by provider+model+
// text, so repeat runs are free and offline. The local provider is deterministic
// and instant, so it is never persisted.
const REMOTE = EMBED_PROVIDER === 'gemini' || EMBED_PROVIDER === 'huggingface' || EMBED_PROVIDER === 'st';
const activeModel = EMBED_PROVIDER === 'gemini' ? GEMINI_EMBED_MODEL
  : EMBED_PROVIDER === 'huggingface' ? EMBED_MODEL
  : EMBED_PROVIDER === 'st' ? ST_MODEL : 'local';
const CACHE_DIR = path.join(require('../config/paths').VECTOR_DB_DIR, 'embed_cache');
const CACHE_FILE = path.join(CACHE_DIR, `${EMBED_PROVIDER}__${activeModel.replace(/[\\/:]/g, '_')}.json`);
const DISABLE_DISK_CACHE = process.env.AIVAIDYA_EMBED_DISK_CACHE === 'false';

let _diskLoaded = false;
let _diskDirty = 0;

function _loadDiskCache() {
  if (_diskLoaded || !REMOTE || DISABLE_DISK_CACHE) return;
  _diskLoaded = true;
  try {
    if (fs.existsSync(CACHE_FILE)) {
      const raw = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
      for (const [k, v] of Object.entries(raw)) embeddingCache.set(k, v);
      console.log(`[embeddings] Loaded ${embeddingCache.size} cached vectors from ${path.basename(CACHE_FILE)}`);
    }
  } catch (_) { /* corrupt cache → ignore, recompute */ }
}

/** Service boot (Phase 11.12, AI-12): read the vector cache asynchronously. */
async function preloadDiskCache() {
  if (_diskLoaded || !REMOTE || DISABLE_DISK_CACHE) return;
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed file under VECTOR_DB_DIR, never user input
    const raw = JSON.parse(await fs.promises.readFile(CACHE_FILE, 'utf8'));
    for (const [k, v] of Object.entries(raw)) embeddingCache.set(k, v);
  } catch (_) { /* none yet, or corrupt → recompute */ }
  _diskLoaded = true;
}

function _flushDiskCache() {
  if (!REMOTE || DISABLE_DISK_CACHE || _diskDirty === 0) return;
  try {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    const obj = {};
    for (const [k, v] of embeddingCache) obj[k] = v;
    fs.writeFileSync(CACHE_FILE, JSON.stringify(obj));
    _diskDirty = 0;
  } catch (err) {
    console.warn('[embeddings] disk cache flush failed:', err.message);
  }
}

// Flush once on process exit so a bulk ingest persists without per-item writes.
process.once('exit', _flushDiskCache);

/** The periodic flush, written asynchronously so a request never waits on it (AI-12). */
let _flushing = false;
async function _flushDiskCacheAsync() {
  if (_flushing || !REMOTE || DISABLE_DISK_CACHE || _diskDirty === 0) return;
  _flushing = true;
  const dirty = _diskDirty;
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed file under VECTOR_DB_DIR, never user input
    await fs.promises.mkdir(CACHE_DIR, { recursive: true });
    const obj = {};
    for (const [k, v] of embeddingCache) obj[k] = v;
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed file under VECTOR_DB_DIR, never user input
    await fs.promises.writeFile(CACHE_FILE, JSON.stringify(obj));
    _diskDirty = Math.max(0, _diskDirty - dirty);
  } catch (err) {
    console.warn('[embeddings] disk cache flush failed:', err.message);
  } finally {
    _flushing = false;
  }
}

function hashText(text) {
  // Key includes provider+model so switching providers never returns a
  // wrong-dimensional cached vector.
  return crypto.createHash('md5').update(`${EMBED_PROVIDER}:${activeModel}:${text}`).digest('hex');
}

// ─── Local feature-hashing embedding (no external dependencies) ───────────────

/**
 * Deterministic 32-bit FNV-1a hash of a token, mixed with a seed.
 */
function fnv1a(token, seed) {
  let h = (2166136261 ^ seed) >>> 0;
  for (let i = 0; i < token.length; i++) {
    h ^= token.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Tokenize into unigrams + bigrams for richer lexical signal.
 */
function featureTokens(text) {
  const words = text.toLowerCase().split(/\W+/).filter(w => w.length > 1);
  const tokens = words.slice();
  for (let i = 0; i < words.length - 1; i++) {
    tokens.push(`${words[i]}_${words[i + 1]}`);
  }
  return tokens;
}

/**
 * Signed feature-hashing vectorizer with sublinear term-frequency weighting
 * and L2 normalization. Produces a fixed-length vector suitable for cosine
 * similarity. Fully deterministic and offline.
 */
function localEmbed(text) {
  const vec = new Array(LOCAL_EMBED_DIM).fill(0);
  const tokens = featureTokens(text);
  if (tokens.length === 0) return vec;

  const tf = {};
  for (const t of tokens) tf[t] = (tf[t] || 0) + 1;

  for (const token in tf) {
    const weight = 1 + Math.log(tf[token]);          // sublinear TF
    const idx = fnv1a(token, 0) % LOCAL_EMBED_DIM;
    const sign = (fnv1a(token, 0x9e3779b9) & 1) ? 1 : -1; // signed hashing reduces collisions
    vec[idx] += sign * weight;
  }

  // L2 normalize
  let norm = 0;
  for (const v of vec) norm += v * v;
  norm = Math.sqrt(norm) || 1;
  for (let i = 0; i < vec.length; i++) vec[i] /= norm;
  return vec;
}

/**
 * Sleep utility for exponential backoff.
 */
function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Call HuggingFace Inference API with retry on 503 (model loading).
 */
async function callHuggingFace(inputs, retries = 3) {
  const apiKey = process.env.HUGGINGFACE_API_KEY;
  if (!apiKey) throw new Error('HUGGINGFACE_API_KEY not configured');

  const url = `${HF_API_URL}${EMBED_MODEL}`;

  for (let attempt = 0; attempt < retries; attempt++) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ inputs }),
        signal: callTimeout(15000),
      });

      if (res.status === 503) {
        // Model is loading — wait and retry
        const waitMs = Math.pow(2, attempt) * 1000;
        console.warn(`[embeddings] HF model loading, retry in ${waitMs}ms`);
        if (waitMs >= remainingMs()) break; // no retry past the request deadline
        await sleep(waitMs);
        continue;
      }

      if (!res.ok) {
        const err = await res.text();
        throw new Error(`HuggingFace API error ${res.status}: ${err}`);
      }

      return await res.json();
    } catch (err) {
      if (attempt === retries - 1 || Math.pow(2, attempt) * 500 >= remainingMs()) throw err;
      await sleep(Math.pow(2, attempt) * 500);
    }
  }
  throw new Error('HuggingFace API failed after retries');
}

/**
 * Embed a single text via the HuggingFace Inference API.
 * Returns a pooled number[] vector. Throws on any failure (caller falls back).
 */
async function huggingFaceEmbed(text) {
  const result = await callHuggingFace(text);

  // HF returns: number[][] (one vector per token) or number[] (pooled).
  // For sentence transformers, it typically returns number[][] — mean-pool it.
  if (Array.isArray(result[0])) {
    const numTokens = result.length;
    const dim = result[0].length;
    const vector = new Array(dim).fill(0);
    for (const tokenVec of result) {
      for (let i = 0; i < dim; i++) vector[i] += tokenVec[i];
    }
    return vector.map(v => v / numTokens);
  }
  return result;
}

/**
 * Embed a single text via the Google Gemini embedding API.
 * Returns a number[] vector. Throws on any failure (caller falls back to local).
 */
async function geminiEmbed(text, retries = 4) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error('GEMINI_API_KEY not configured');

  const url = `${GEMINI_EMBED_URL}/${GEMINI_EMBED_MODEL}:embedContent?key=${apiKey}`;

  let lastErr;
  for (let attempt = 0; attempt < retries; attempt++) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: `models/${GEMINI_EMBED_MODEL}`,
          content: { parts: [{ text }] },
        }),
        signal: callTimeout(20000),
      });

      // Retry on rate-limit (429) and transient 5xx — the main cause of the
      // partial-fallback / mixed-dimension corruption during batch ingest.
      if (res.status === 429 || res.status >= 500) {
        const waitMs = Math.pow(2, attempt) * 800;
        if (waitMs >= remainingMs()) break; // no retry past the request deadline
        await sleep(waitMs);
        lastErr = new Error(`Gemini embed ${res.status} (retrying)`);
        continue;
      }

      if (!res.ok) {
        const err = await res.text().catch(() => '');
        throw new Error(`Gemini embed ${res.status}: ${err.slice(0, 150)}`);
      }

      const data = await res.json();
      const values = data?.embedding?.values;
      if (!Array.isArray(values) || values.length === 0) {
        throw new Error('Gemini embed returned empty vector');
      }
      return values;
    } catch (err) {
      lastErr = err;
      if (attempt === retries - 1 || Math.pow(2, attempt) * 500 >= remainingMs()) break;
      await sleep(Math.pow(2, attempt) * 500);
    }
  }
  throw lastErr || new Error('Gemini embed failed after retries');
}

/**
 * Embed via the local GPU sentence-transformers service. Throws on failure
 * (caller decides fallback). No external quota — runs on the machine's GPU.
 */
async function stEmbed(text) {
  const res = await fetch(`${ST_URL}/embed`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ texts: [text], normalize: true }),
    signal: callTimeout(30000),
  });
  if (!res.ok) throw new Error(`ST service ${res.status}`);
  const data = await res.json();
  const v = data?.embeddings?.[0];
  if (!Array.isArray(v) || v.length === 0) throw new Error('ST service returned empty vector');
  return v;
}

/** The configured embedder cannot answer (Phase 11.8, B-48). */
class EmbeddingUnavailableError extends Error {
  constructor(message) {
    super(message);
    this.name = 'EmbeddingUnavailableError';
  }
}

/**
 * Get embedding for a single text string. Returns a flat number[] vector.
 *
 * Never mixes vector spaces (Phase 11.8, B-48): when the configured embedder fails, this
 * throws EmbeddingUnavailableError instead of returning a vector from another model — a
 * local vector compared with an index built by another model scores meaninglessly (same
 * dimension) or zero (different dimension). The orchestrator then answers without retrieval
 * and says so.
 */
async function getEmbedding(text, opts = {}) {
  // `strict` (ingestion) is kept for callers; every failure now throws (see above).
  void opts;
  _loadDiskCache();
  const hash = hashText(text);
  if (embeddingCache.has(hash)) return embeddingCache.get(hash);

  let vector;
  if (EMBED_PROVIDER === 'st') {
    try {
      vector = await stEmbed(text);
    } catch (err) {
      throw new EmbeddingUnavailableError(`ST embed failed: ${err.message}`);
    }
  } else if (EMBED_PROVIDER === 'gemini' && process.env.GEMINI_API_KEY) {
    try {
      vector = await geminiEmbed(text);
    } catch (err) {
      throw new EmbeddingUnavailableError(`Gemini embed failed: ${err.message}`);
    }
  } else if (EMBED_PROVIDER === 'huggingface' && process.env.HUGGINGFACE_API_KEY) {
    try {
      vector = await huggingFaceEmbed(text);
    } catch (err) {
      throw new EmbeddingUnavailableError(`HuggingFace embed failed: ${err.message}`);
    }
  } else if (EMBED_PROVIDER === 'gemini' || EMBED_PROVIDER === 'huggingface') {
    throw new EmbeddingUnavailableError(`${EMBED_PROVIDER} embeddings are configured but its API key is not`);
  } else {
    vector = localEmbed(text);
  }

  embeddingCache.set(hash, vector);
  // Persist remote-provider vectors so subsequent runs don't re-hit the API.
  // Flush periodically during long ingests (plus the process-exit flush).
  if (REMOTE && !DISABLE_DISK_CACHE) {
    _diskDirty++;
    if (_diskDirty >= 25) void _flushDiskCacheAsync();
  }
  return vector;
}

/**
 * Get embeddings for multiple texts (batched).
 * Returns number[][]
 */
async function getEmbeddings(texts) {
  const results = [];
  // HF Inference API processes one at a time for free tier
  for (const text of texts) {
    results.push(await getEmbedding(text));
  }
  return results;
}

/**
 * Cosine similarity between two vectors.
 */
function cosineSimilarity(a, b) {
  if (a.length !== b.length) return 0;
  let dot = 0, normA = 0, normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

module.exports = { getEmbedding, getEmbeddings, cosineSimilarity, EmbeddingUnavailableError, preloadDiskCache };
