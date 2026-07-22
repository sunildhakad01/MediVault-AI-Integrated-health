// AI-Vaidya — reranker.js | MediVault Platform
// ==============================================
// Two-stage retrieval reranking (Roadmap A7): the retriever fetches a broad
// candidate set; the reranker reads query+document TOGETHER (true cross-encoder
// semantics) and selects the top-K.
//
// Provider is chosen via AIVAIDYA_RERANK_PROVIDER:
//   'tfidf'        → offline TF-IDF cosine (default; fast, no quota)
//   'llm'          → Gemini LLM cross-encoder — one batched call scores all
//                    candidates together (quota-efficient, verified)
//   'crossencoder' → HuggingFace cross-encoder model (e.g. MedCPT / BGE-reranker)
//                    via the Inference API; needs a valid HUGGINGFACE_API_KEY
//
// EVERY remote path falls back to TF-IDF on any failure, so reranking never
// breaks the pipeline.

const HF_ROUTER_URL = 'https://router.huggingface.co/hf-inference/models/';

// ─── TF-IDF cosine similarity reranker (offline default) ─────────────────────

function tokenize(text) {
  return text.toLowerCase().split(/\W+/).filter(w => w.length > 2);
}

function buildTFVector(tokens, vocab) {
  const tf = {};
  for (const t of tokens) tf[t] = (tf[t] || 0) + 1;
  return vocab.map(v => (tf[v] || 0) / (tokens.length || 1));
}

function dotProduct(a, b) { return a.reduce((sum, val, i) => sum + val * b[i], 0); }
function norm(a) { return Math.sqrt(a.reduce((sum, val) => sum + val * val, 0)); }

function tfidfSimilarity(queryTokens, chunkTokens) {
  const vocab = [...new Set([...queryTokens, ...chunkTokens])];
  const qVec = buildTFVector(queryTokens, vocab);
  const cVec = buildTFVector(chunkTokens, vocab);
  const n = norm(qVec) * norm(cVec);
  return n === 0 ? 0 : dotProduct(qVec, cVec) / n;
}

function tfidfRerank(query, chunks, topK = 5) {
  const queryTokens = tokenize(query);
  const scored = chunks.map(chunk => ({
    ...chunk,
    rerank_score: tfidfSimilarity(queryTokens, tokenize(chunk.content)),
  }));
  scored.sort((a, b) => b.rerank_score - a.rerank_score);
  return scored.slice(0, topK);
}

// ─── LLM cross-encoder (one batched call, shared fallback chain) ─────────────

/**
 * Score up to `maxCandidates` chunks in a SINGLE LLM call by asking for a JSON
 * array of 0–1 relevance scores. Reading query and every passage together is
 * exactly cross-encoder behaviour, and batching keeps it to one request.
 *
 * Routed through the shared llm_client (Gemini → Groq-70B → Groq-8B) so it keeps
 * working when Gemini is quota-limited, and the client's circuit breaker avoids
 * re-hitting a 429'd provider on every query.
 */
async function llmCrossEncoderRerank(query, chunks, topK = 5, maxCandidates = 12) {
  const { callLLM } = require('../core/llm_client');

  const candidates = chunks.slice(0, maxCandidates);
  const passages = candidates
    .map((c, i) => `[${i}] ${c.content.slice(0, 500).replace(/\s+/g, ' ')}`)
    .join('\n');

  const systemPrompt = 'You are a precise medical retrieval reranker. You output ONLY a JSON array, no prose.';
  const userMessage = `Rate how well each passage answers the query (0.0 = irrelevant, 1.0 = fully answers).
Query: "${query}"

Passages:
${passages}

Return ONLY a JSON array of ${candidates.length} objects {"i": <index>, "s": <relevance 0.0-1.0>}.`;

  const { text } = await callLLM({ systemPrompt, userMessage, maxTokens: 400, temperature: 0 });
  const scores = JSON.parse((text || '').match(/\[[\s\S]*\]/)?.[0] || '[]');

  const scoreByIdx = new Map(scores.map(o => [Number(o.i), Math.min(1, Math.max(0, Number(o.s)))]));
  const reranked = candidates.map((c, i) => ({
    ...c,
    rerank_score: scoreByIdx.has(i) ? scoreByIdx.get(i) : 0,
  }));
  reranked.sort((a, b) => b.rerank_score - a.rerank_score);
  return reranked.slice(0, topK);
}

// ─── HuggingFace cross-encoder (MedCPT / BGE-reranker / ms-marco) ─────────────

/**
 * Rerank via a HuggingFace cross-encoder using the sentence-similarity task
 * shape ({ source_sentence, sentences[] } → number[] of scores). Works with
 * cross-encoder/* and MedCPT cross-encoders. Requires a valid HF token.
 */
async function hfCrossEncoderRerank(query, chunks, topK = 5, maxCandidates = 20) {
  const apiKey = process.env.HUGGINGFACE_API_KEY;
  if (!apiKey) throw new Error('HUGGINGFACE_API_KEY not set');
  const model = process.env.AIVAIDYA_RERANK_MODEL || 'cross-encoder/ms-marco-MiniLM-L-6-v2';

  const candidates = chunks.slice(0, maxCandidates);
  const res = await fetch(`${HF_ROUTER_URL}${model}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      inputs: { source_sentence: query, sentences: candidates.map(c => c.content.slice(0, 500)) },
    }),
    signal: AbortSignal.timeout(15000),
  });

  if (!res.ok) throw new Error(`HF rerank ${res.status}`);
  const scores = await res.json();
  if (!Array.isArray(scores)) throw new Error('HF rerank: unexpected response shape');

  const reranked = candidates.map((c, i) => ({ ...c, rerank_score: Number(scores[i]) || 0 }));
  reranked.sort((a, b) => b.rerank_score - a.rerank_score);
  return reranked.slice(0, topK);
}

// ─── Confidence banding ───────────────────────────────────────────────────────

function bandConfidence(topScore, provider) {
  // LLM/HF scores are calibrated 0–1 relevance; TF-IDF cosine tops out lower.
  if (provider === 'tfidf') {
    if (topScore >= 0.25) return 'high';
    if (topScore >= 0.10) return 'medium';
    return 'low';
  }
  if (topScore >= 0.6) return 'high';
  if (topScore >= 0.35) return 'medium';
  return 'low';
}

// ─── Main reranker ────────────────────────────────────────────────────────────

/**
 * Rerank chunks and return the top-K with a retrieval-confidence band.
 * @param {string} query
 * @param {Array} chunks
 * @param {number} topK
 * @param {boolean|object} [opts] - legacy `useGemini` boolean, or { provider }
 * @returns {{ chunks: Array, retrieval_confidence: 'high'|'medium'|'low', provider: string }}
 */
async function rerank(query, chunks, topK = 5, opts = {}) {
  if (!chunks || chunks.length === 0) {
    return { chunks: [], retrieval_confidence: 'low', provider: 'none' };
  }

  // Back-compat: a truthy boolean 4th arg used to mean "use Gemini".
  const legacyGemini = opts === true;
  const requested = (typeof opts === 'object' && opts.provider)
    || process.env.AIVAIDYA_RERANK_PROVIDER
    || (legacyGemini ? 'llm' : 'tfidf');

  let reranked;
  let provider = requested;
  try {
    if (requested === 'llm') {
      reranked = await llmCrossEncoderRerank(query, chunks, topK);
    } else if (requested === 'crossencoder') {
      reranked = await hfCrossEncoderRerank(query, chunks, topK);
    } else {
      reranked = tfidfRerank(query, chunks, topK);
      provider = 'tfidf';
    }
  } catch (err) {
    console.warn(`[reranker] ${requested} rerank failed, falling back to tfidf: ${err.message}`);
    reranked = tfidfRerank(query, chunks, topK);
    provider = 'tfidf';
  }

  const topScore = reranked[0]?.rerank_score ?? 0;
  return { chunks: reranked, retrieval_confidence: bandConfidence(topScore, provider), provider };
}

module.exports = { rerank, tfidfRerank, llmCrossEncoderRerank, hfCrossEncoderRerank };
