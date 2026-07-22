// AI-Vaidya — knowledge_graph.js | MediVault Platform
// ======================================================
// GraphRAG knowledge graph (Roadmap A8). Nodes are medical concepts (the A3
// ontology slugs already stamped on every chunk — "the node identifiers for
// free"); edges are relationships between them:
//   • co-occurrence  — concepts appearing in the same chunk (weighted)
//   • typed relations — contraindicates / preferred_in / first_line_for /
//     avoid_in / treats / interacts_with / dose_adjust_in / causes, extracted
//     from the chunk text with clinical patterns.
//
// Retrieval then traverses relationships (multi-hop) rather than matching text,
// which is what makes questions like "alternatives for a patient on drug X with
// condition Y and renal impairment" answerable — flat vector search cannot hop.
//
// Build:  node ai_vaidya/rag/graph/graph_build.js
// Graph is persisted to ai_vaidya/vector_store/graph.json.

const { CONCEPTS, normalizeConcepts } = require('../../utils/medical_ner');

const CONCEPT_TYPE = {};
for (const c of CONCEPTS) CONCEPT_TYPE[c.slug] = c.type;

// Half-width (chars) of the text window scanned around a relation cue. Typed
// edges only connect concepts that co-occur INSIDE this window, not anywhere in
// the chunk — this is what keeps "metformin --contraindicates--> CKD" precise
// instead of wrongly linking metformin to every condition in the section.
const RELATION_WINDOW = 130;

// ─── Typed relation extraction ─────────────────────────────────────────────────
// Each pattern maps a cue in the text to a directed, typed edge between the
// drug/intervention concept(s) and the condition concept(s) co-present in the
// same chunk. Heuristic but high-precision on guideline prose.

// `re` uses the global flag so we can walk every occurrence and window around it.
const RELATION_CUES = [
  { type: 'contraindicates', re: /contraindicat/gi, from: ['drug'], to: ['condition'] },
  { type: 'avoid_in', re: /\bavoid(ed)?\b/gi, from: ['drug'], to: ['condition'] },
  { type: 'preferred_in', re: /\bpreferred\b/gi, from: ['drug'], to: ['condition'] },
  { type: 'first_line_for', re: /\bfirst[-\s]?line\b/gi, from: ['drug'], to: ['condition'] },
  { type: 'second_line_for', re: /\bsecond[-\s]?line\b/gi, from: ['drug'], to: ['condition'] },
  { type: 'dose_adjust_in', re: /\b(reduce|adjust|extend|halv|lower)\w*\b/gi, from: ['drug'], to: ['condition'] },
  { type: 'treats', re: /\b(treat\w*|management|therapy|used for|indicated)\b/gi, from: ['drug', 'procedure'], to: ['condition'] },
  { type: 'interacts_with', re: /\binteract\w*/gi, from: ['drug'], to: ['drug'] },
  { type: 'screens_for', re: /\bscreen\w*/gi, from: ['lab', 'procedure'], to: ['condition'] },
  { type: 'diagnoses', re: /\b(diagnos\w*|criteria|marker for)\b/gi, from: ['lab'], to: ['condition'] },
];

function edgeKey(from, to, type) { return `${from}${to}${type}`; }

/**
 * Build the knowledge graph from stored chunks.
 * @param {Array} docs - [{ id, content, metadata:{ concepts:[] } }]
 * @returns {{ nodes: object, edges: Array, meta: object }}
 */
function build(docs) {
  const nodes = {};   // slug → { slug, type, chunks:Set, count }
  const edges = new Map(); // edgeKey → { from, to, type, weight, chunks:Set }

  const addNode = (slug) => {
    if (!nodes[slug]) nodes[slug] = { slug, type: CONCEPT_TYPE[slug] || 'concept', chunks: new Set(), count: 0 };
    return nodes[slug];
  };
  const addEdge = (from, to, type, chunkId) => {
    if (from === to) return;
    const key = edgeKey(from, to, type);
    let e = edges.get(key);
    if (!e) { e = { from, to, type, weight: 0, chunks: new Set() }; edges.set(key, e); }
    e.weight += 1;
    e.chunks.add(chunkId);
  };

  for (const doc of docs) {
    const concepts = Array.isArray(doc.metadata?.concepts) ? doc.metadata.concepts : [];
    if (concepts.length === 0) continue;

    for (const slug of concepts) {
      const n = addNode(slug);
      n.chunks.add(doc.id);
      n.count += 1;
    }

    // Co-occurrence edges (undirected, stored both ways for easy traversal).
    for (let i = 0; i < concepts.length; i++) {
      for (let j = i + 1; j < concepts.length; j++) {
        addEdge(concepts[i], concepts[j], 'co_occurs', doc.id);
        addEdge(concepts[j], concepts[i], 'co_occurs', doc.id);
      }
    }

    // Typed relations (proximity-scoped): for each cue occurrence, connect only
    // the from-type → to-type concepts that appear within RELATION_WINDOW chars
    // of the cue — not every concept in the chunk.
    const text = doc.content || '';
    for (const cue of RELATION_CUES) {
      cue.re.lastIndex = 0;
      let m;
      while ((m = cue.re.exec(text)) !== null) {
        const start = Math.max(0, m.index - RELATION_WINDOW);
        const end = Math.min(text.length, m.index + RELATION_WINDOW);
        const local = normalizeConcepts(text.slice(start, end));
        const froms = local.filter(s => cue.from.includes(CONCEPT_TYPE[s]));
        const tos = local.filter(s => cue.to.includes(CONCEPT_TYPE[s]));
        for (const f of froms) for (const t of tos) addEdge(f, t, cue.type, doc.id);
      }
    }
  }

  // Serialise (Sets → arrays).
  const nodesOut = {};
  for (const [slug, n] of Object.entries(nodes)) {
    nodesOut[slug] = { slug, type: n.type, count: n.count, chunks: [...n.chunks] };
  }
  const edgesOut = [...edges.values()].map(e => ({
    from: e.from, to: e.to, type: e.type, weight: e.weight, chunks: [...e.chunks],
  }));

  return {
    nodes: nodesOut,
    edges: edgesOut,
    meta: { built_at: new Date().toISOString(), node_count: Object.keys(nodesOut).length, edge_count: edgesOut.length },
  };
}

// ─── Graph queries (over a loaded graph object) ────────────────────────────────

/**
 * Adjacency lookup: neighbours of a node, optionally filtered by edge type.
 */
function neighbors(graph, slug, { types = null } = {}) {
  const out = [];
  for (const e of graph.edges) {
    if (e.from !== slug) continue;
    if (types && !types.includes(e.type)) continue;
    out.push(e);
  }
  return out;
}

/**
 * Multi-hop concept expansion from seed concepts. Returns a scored map of
 * reachable concepts (score decays with hop distance and grows with edge
 * weight), excluding the seeds themselves.
 * @returns {Map<slug, { score, viaTypes:Set }>}
 */
function expand(graph, seeds, { hops = 2, typeFilter = null, maxNodes = 40 } = {}) {
  const reached = new Map();
  let frontier = new Map(seeds.map(s => [s, 1]));
  const seedSet = new Set(seeds);

  for (let h = 0; h < hops; h++) {
    const next = new Map();
    const decay = 1 / (h + 2); // hop 0→1/2, hop 1→1/3 ...
    for (const [slug, inScore] of frontier) {
      for (const e of neighbors(graph, slug, { types: typeFilter })) {
        if (seedSet.has(e.to)) continue;
        const contribution = inScore * decay * Math.log(1 + e.weight);
        const prev = reached.get(e.to) || { score: 0, viaTypes: new Set() };
        prev.score += contribution;
        prev.viaTypes.add(e.type);
        reached.set(e.to, prev);
        next.set(e.to, (next.get(e.to) || 0) + contribution);
      }
    }
    frontier = next;
    if (frontier.size === 0) break;
  }

  // Keep the strongest expanded concepts.
  return new Map([...reached.entries()].sort((a, b) => b[1].score - a[1].score).slice(0, maxNodes));
}

/**
 * Chunk IDs associated with a set of concepts (union), for graph-guided fetch.
 */
function chunksForConcepts(graph, slugs) {
  const ids = new Set();
  for (const slug of slugs) {
    const n = graph.nodes[slug];
    if (n) for (const c of n.chunks) ids.add(c);
  }
  return ids;
}

module.exports = { build, neighbors, expand, chunksForConcepts, RELATION_CUES };
