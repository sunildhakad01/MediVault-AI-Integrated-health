// AI-Vaidya — graph_store.js | MediVault Platform
// ==================================================
// Lazy loader + singleton for the GraphRAG knowledge graph (Roadmap A8).
// Loads graph.json once; exposes expansion/traversal helpers to the retriever.

const fs = require('fs');
const path = require('path');
const kg = require('./knowledge_graph');

const GRAPH_FILE = path.join(require('../../config/paths').VECTOR_DB_DIR, 'graph.json');

let _graph = null;
let _loaded = false;

function load() {
  if (_loaded) return _graph;
  _loaded = true;
  try {
    if (fs.existsSync(GRAPH_FILE)) {
      _graph = JSON.parse(fs.readFileSync(GRAPH_FILE, 'utf8'));
    }
  } catch (_) { _graph = null; }
  return _graph;
}

/** Service boot (Phase 11.12, AI-12): read the graph asynchronously before the first request. */
async function preload() {
  if (_loaded) return;
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed file under VECTOR_DB_DIR, never user input
    _graph = JSON.parse(await fs.promises.readFile(GRAPH_FILE, 'utf8'));
  } catch (_) { _graph = null; }
  _loaded = true;
}

function isAvailable() {
  return Boolean(load());
}

/**
 * Expand seed concepts to related concepts via graph traversal.
 * @returns {{ concepts: string[], detail: Map }}
 */
function expandConcepts(seeds, opts = {}) {
  const g = load();
  if (!g || seeds.length === 0) return { concepts: [], detail: new Map() };
  const detail = kg.expand(g, seeds, opts);
  return { concepts: [...detail.keys()], detail };
}

/**
 * Chunk IDs tagged with any of the given concepts.
 */
function chunkIdsForConcepts(slugs) {
  const g = load();
  if (!g) return new Set();
  return kg.chunksForConcepts(g, slugs);
}

function stats() {
  const g = load();
  return g ? g.meta : null;
}

module.exports = { load, preload, isAvailable, expandConcepts, chunkIdsForConcepts, stats };
