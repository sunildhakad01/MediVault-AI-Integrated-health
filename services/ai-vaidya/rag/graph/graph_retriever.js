// AI-Vaidya — graph_retriever.js | MediVault Platform
// ======================================================
// Graph-augmented retrieval (Roadmap A8 / GraphRAG). Given the base hybrid
// results, it:
//   1. extracts the query's concepts (A3 ontology),
//   2. traverses the knowledge graph to related concepts (multi-hop) — e.g.
//      metformin + CKD → sglt2_inhibitor, arb (the *alternatives*),
//   3. fetches chunks tagged with those related concepts (audience-filtered),
//   4. fuses them with the base results and applies a concept-overlap boost.
//
// This lets multi-hop clinical questions ("alternatives for a patient on drug X
// with condition Y and renal impairment") surface chunks that flat vector search
// never ranks, because the connection is relational, not lexical.

const { vectorStore } = require('../vector_store');
const graphStore = require('./graph_store');
const { normalizeConcepts } = require('../../utils/medical_ner');

/**
 * @param {string} query
 * @param {Array}  baseResults - fused dense+sparse hits from hybridRetrieve
 * @param {object} filter      - retrieval filter (audience/PHI) — enforced on graph fetch too
 * @param {number} topK
 * @param {object} [opts]
 * @returns {Promise<{ results: Array, expandedConcepts: string[] }>}
 */
async function augmentWithGraph(query, baseResults, filter, topK = 20, opts = {}) {
  if (!graphStore.isAvailable()) return { results: baseResults, expandedConcepts: [] };

  const seeds = normalizeConcepts(query);
  if (seeds.length === 0) return { results: baseResults, expandedConcepts: [] };

  const hops = opts.hops ?? 2;
  const { concepts: expanded, detail } = graphStore.expandConcepts(seeds, { hops, maxNodes: 25 });
  if (expanded.length === 0) return { results: baseResults, expandedConcepts: [] };

  // The concept set we care about for boosting = seeds + graph-expanded.
  const boostSet = new Set([...seeds, ...expanded]);

  // Graph-guided fetch: chunks tagged with the strongest expanded concepts,
  // audience/PHI-filtered so policy still holds.
  const topExpanded = expanded.slice(0, 12);
  const graphIds = graphStore.chunkIdsForConcepts([...seeds, ...topExpanded]);
  const graphChunks = await vectorStore.getByIds(graphIds, filter);

  // Merge base + graph chunks by id, keeping base rank via a decaying prior.
  const merged = new Map();
  baseResults.forEach((r, rank) => {
    merged.set(r.id, { ...r, score: (r.score || 0) + 1 / (rank + 1) });
  });
  for (const c of graphChunks) {
    if (!merged.has(c.id)) merged.set(c.id, { ...c, score: 0 });
  }

  // Concept-overlap boost: reward chunks whose concepts intersect the graph
  // neighbourhood, weighted by each expanded concept's traversal score.
  for (const item of merged.values()) {
    const cc = Array.isArray(item.metadata?.concepts) ? item.metadata.concepts : [];
    let boost = 0;
    for (const slug of cc) {
      if (seeds.includes(slug)) boost += 0.25;
      else if (detail.has(slug)) boost += Math.min(0.2, detail.get(slug).score);
    }
    item.score += boost;
    item.graph_boost = boost;
  }

  const results = [...merged.values()].sort((a, b) => b.score - a.score).slice(0, topK);
  return { results, expandedConcepts: expanded };
}

module.exports = { augmentWithGraph };
