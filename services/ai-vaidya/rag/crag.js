// AI-Vaidya — crag.js | MediVault Platform
// ===========================================
// Corrective RAG (Roadmap A8). Grades the first-pass retrieval; when it is weak,
// runs ONE corrective retrieval pass using query transformation (multi-query +
// step-back), then fuses the results. Iteration is hard-capped at 1 extra pass
// to bound latency/cost and stays inside a single agent's retrieval loop (it is
// not multi-agent fan-out — consistent with the one-agent-per-query rule).

const { hybridRetrieve, reciprocalRankFusion } = require('./retriever');
const { multiQuery } = require('./query_transform');
const { normalizeConcepts } = require('../utils/medical_ner');

/**
 * Grade a retrieval result: 'correct' | 'ambiguous' | 'incorrect'.
 * Signals: rerank/retrieval confidence, number of hits, and whether the query's
 * medical concepts actually appear in the top chunks (a concept-mismatch is the
 * classic "retrieved something, but not the right thing" failure).
 */
function gradeRetrieval(query, chunks, retrievalConfidence) {
  if (!chunks || chunks.length === 0) return 'incorrect';

  const qConcepts = new Set(normalizeConcepts(query));
  let conceptHit = qConcepts.size === 0; // no concepts to match → don't penalise
  if (!conceptHit) {
    for (const c of chunks.slice(0, 3)) {
      const cc = Array.isArray(c.metadata?.concepts) ? c.metadata.concepts : [];
      if (cc.some(x => qConcepts.has(x))) { conceptHit = true; break; }
    }
  }

  if (retrievalConfidence === 'high' && conceptHit) return 'correct';
  if (retrievalConfidence === 'low' || !conceptHit) return 'incorrect';
  return 'ambiguous';
}

/**
 * Corrective retrieval. Returns the (possibly improved) chunk list plus metadata
 * about whether a correction was applied.
 *
 * @param {string} query
 * @param {object} filter          - retrieval filter (incl. audience)
 * @param {Array}  initialChunks   - reranked first-pass chunks
 * @param {string} retrievalConfidence
 * @param {object} [opts]
 * @param {number} [opts.topK=20]
 * @param {object} [opts.weights]
 * @returns {Promise<{ chunks: Array, grade: string, corrected: boolean }>}
 */
async function correctiveRetrieve(query, filter, initialChunks, retrievalConfidence, opts = {}) {
  const topK = opts.topK ?? 20;
  const weights = opts.weights ?? { dense: 0.6, sparse: 0.4 };

  const grade = gradeRetrieval(query, initialChunks, retrievalConfidence);
  if (grade === 'correct') {
    return { chunks: initialChunks, grade, corrected: false };
  }

  // Corrective pass: reformulate and retrieve for each variant (excluding the
  // original, already tried), then fuse everything with RRF.
  const variants = multiQuery(query).filter(v => v !== query);
  if (variants.length === 0) {
    return { chunks: initialChunks, grade, corrected: false };
  }

  const lists = [{ results: initialChunks, weight: 1.0 }];
  for (const v of variants) {
    const res = await hybridRetrieve(v, topK, weights, filter).catch(() => []);
    if (res.length) lists.push({ results: res, weight: 0.8 });
  }

  const fused = reciprocalRankFusion(lists);
  return { chunks: fused, grade, corrected: fused.length > 0 };
}

module.exports = { gradeRetrieval, correctiveRetrieve };
