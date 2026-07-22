// AI-Vaidya — graph_build.js | MediVault Platform
// ==================================================
// Build the GraphRAG knowledge graph from the current vector store and persist
// it to ai_vaidya/vector_store/graph.json (Roadmap A8).
//
//   node ai_vaidya/rag/graph/graph_build.js
//
// Re-run after any corpus change (npm run rag:ingest). Fast + offline — it reads
// the concept tags already on each chunk, so no embeddings/LLM calls.

require('../../config/load_env');
const fs = require('fs');
const path = require('path');
const { vectorStore } = require('../vector_store');
const kg = require('./knowledge_graph');

const OUT = path.join(process.env.VECTOR_DB_PATH || './ai_vaidya/vector_store', 'graph.json');

function main() {
  vectorStore._ensureLoaded();
  const docs = vectorStore.documents.filter(d => !d.metadata?.patient_id); // shared corpus only
  if (docs.length === 0) {
    console.error('[graph] Vector store empty — run sources.js --reset first.');
    process.exit(2);
  }

  const graph = kg.build(docs);
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(graph));

  console.log(`[graph] Built knowledge graph: ${graph.meta.node_count} nodes, ${graph.meta.edge_count} edges`);
  // Show the highest-degree concepts + a few typed relations for a sanity check.
  const typed = graph.edges.filter(e => e.type !== 'co_occurs');
  console.log(`[graph] Typed relations: ${typed.length}`);
  for (const e of typed.slice(0, 8)) {
    console.log(`   ${e.from} --${e.type}--> ${e.to} (w=${e.weight})`);
  }
  console.log(`[graph] Written → ${path.relative(process.cwd(), OUT)}`);
}

main();
