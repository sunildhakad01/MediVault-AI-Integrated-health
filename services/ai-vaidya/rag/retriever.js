// AI-Vaidya — retriever.js | MediVault Platform
// ===============================================
// Hybrid search: dense (vector similarity) + sparse (BM25-style keyword),
// fused with Reciprocal Rank Fusion (Roadmap A6). Query is concept-expanded
// (lay↔clinical↔Hindi) before retrieval, and every path honours the audience
// filter so portal policy is enforced at the retrieval layer (A12).

const { getEmbedding } = require('./embeddings');
const { vectorStore } = require('./vector_store');
const { expandQuery } = require('../utils/medical_ner');

// ─── Dense + sparse retrieval (scans in rag/search_core.js; in the worker in the service) ──

/**
 * Dense retrieval using vector similarity.
 */
async function denseRetrieve(query, topK = 20, filter = {}) {
  const queryEmbedding = await getEmbedding(query);
  return vectorStore.denseSearch(queryEmbedding, topK, filter);
}

/**
 * Sparse (keyword) retrieval. Matches against content + the chunk's context
 * prefix / heading path, so heading terms (e.g. a drug name in the section
 * title) contribute to the score even when absent from the chunk body.
 */
async function sparseRetrieve(query, topK = 20, filter = {}) {
  return vectorStore.sparseSearch(query, topK, filter);
}

// ─── Reciprocal Rank Fusion ────────────────────────────────────────────────────

/**
 * Fuse ranked result lists with weighted RRF.
 * RRF(d) = Σ_lists  weight_list / (k + rank_d_in_list)
 * Rank-based fusion is robust to the two scorers living on different scales
 * (cosine vs BM25), which the previous score-blend was not.
 */
function reciprocalRankFusion(lists, k = 60) {
  const fused = new Map();
  for (const { results, weight } of lists) {
    results.forEach((doc, rank) => {
      const contribution = weight / (k + rank + 1);
      const existing = fused.get(doc.id);
      if (existing) {
        existing.score += contribution;
      } else {
        fused.set(doc.id, { ...doc, score: contribution });
      }
    });
  }
  return [...fused.values()].sort((a, b) => b.score - a.score);
}

/**
 * Hybrid retrieval: concept-expand → dense + sparse → RRF.
 *
 * @param {string} query
 * @param {number} topK - final number of results
 * @param {object} weights - { dense, sparse }
 * @param {object} filter - metadata filters, incl. `audiences` (portal policy)
 * @returns {Promise<Array>}
 */
async function hybridRetrieve(query, topK = 20, weights = { dense: 0.6, sparse: 0.4 }, filter = {}) {
  // Concept expansion (A3/A6): lay/Hindi phrasing gains clinical vocabulary,
  // and the detected concept slugs are threaded to dense search for boosting.
  const { expanded, concepts } = expandQuery(query);

  // Optional pgvector backend (A5). Opt-in via VECTOR_DB_TYPE=pgvector; any
  // failure falls through to the in-memory JSON path so the default is never
  // affected by a missing/unreachable DB.
  if ((process.env.VECTOR_DB_TYPE || '').toLowerCase() === 'pgvector') {
    try {
      const pg = require('./stores/pgvector_store');
      const embedding = await getEmbedding(expanded);
      const rows = await pg.hybridSearch(embedding, expanded, topK, weights, filter);
      if (rows.length) return rows;
    } catch (err) {
      console.warn(`[retriever] pgvector path failed, using JSON store: ${err.message}`);
    }
  }

  if (vectorStore.isKnownEmpty()) return [];

  const denseFilter = { ...filter, concepts };

  const [denseResults, sparseResults] = await Promise.all([
    // The embedder being down switches retrieval off (orchestrator) rather than going on with
    // keyword-only results presented as a full search (Phase 11.8, B-48).
    // So is a search that could not run (SearchUnavailableError, AI-12): never an empty
    // result presented as "nothing relevant".
    denseRetrieve(expanded, topK * 2, denseFilter).catch((err) => {
      if (err?.name === 'EmbeddingUnavailableError' || err?.name === 'SearchUnavailableError') throw err;
      return [];
    }),
    sparseRetrieve(expanded, topK * 2, filter).catch((err) => {
      if (err?.name === 'SearchUnavailableError') throw err;
      return [];
    }),
  ]);

  const merged = reciprocalRankFusion([
    { results: denseResults, weight: weights.dense },
    { results: sparseResults, weight: weights.sparse },
  ]);

  // GraphRAG augmentation (A8): traverse the knowledge graph to related concepts
  // and fuse graph-guided chunks. Opt-out via AIVAIDYA_ENABLE_GRAPHRAG=false;
  // a no-op (returns base results) when no graph is built.
  let results = merged;
  if (process.env.AIVAIDYA_ENABLE_GRAPHRAG !== 'false') {
    try {
      const { augmentWithGraph } = require('./graph/graph_retriever');
      results = (await augmentWithGraph(query, merged, filter, topK)).results;
    } catch (_) { /* graph optional — fall back to plain fusion */ }
  }

  // RAPTOR (A8): for BROAD/overview queries only, fuse in summary nodes from the
  // separate summary index so an overview node can surface — without displacing
  // precise leaves on specific queries. Opt-out via AIVAIDYA_ENABLE_RAPTOR=false.
  if (process.env.AIVAIDYA_ENABLE_RAPTOR !== 'false') {
    try {
      const raptor = require('./raptor/raptor_store');
      if (raptor.isAvailable() && raptor.isBroadQuery(query)) {
        const summaries = await raptor.search(expanded, 2, filter);
        if (summaries.length) {
          // For a genuinely broad query, let the overview lead (weight >= base)
          // then supporting leaves follow. Safe because the narrow broad-detector
          // does not fire on specific factual lookups.
          results = reciprocalRankFusion([
            { results, weight: 1.0 },
            { results: summaries, weight: 1.3 },
          ]);
        }
      }
    } catch (_) { /* raptor optional */ }
  }

  return results.slice(0, topK);
}

module.exports = { hybridRetrieve, denseRetrieve, sparseRetrieve, reciprocalRankFusion };
