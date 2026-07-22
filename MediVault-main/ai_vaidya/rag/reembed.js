// AI-Vaidya — reembed.js | MediVault Platform
// =============================================
// Re-embed every stored chunk in place with the CURRENT embedding provider
// (e.g. after switching to a fine-tuned model). Avoids re-fetching/re-chunking —
// content and metadata are preserved, only the vector is recomputed.
//
//   node ai_vaidya/rag/reembed.js
//
// Guards dimensional consistency: aborts if the provider returns a vector whose
// dimension differs mid-run (would corrupt the index).

require('../config/load_env');
const fs = require('fs');
const path = require('path');
const { getEmbedding } = require('./embeddings');

const STORE = path.join(process.env.VECTOR_DB_PATH || './ai_vaidya/vector_store', 'store.json');

async function main() {
  if (!fs.existsSync(STORE)) { console.error('[reembed] no store.json'); process.exit(2); }
  const docs = JSON.parse(fs.readFileSync(STORE, 'utf8'));
  if (docs.length === 0) { console.error('[reembed] store empty'); process.exit(2); }

  let dim = null;
  let done = 0;
  for (const d of docs) {
    const vec = await getEmbedding(d.embed_text || d.content, { strict: true });
    if (dim === null) dim = vec.length;
    else if (vec.length !== dim) {
      console.error(`[reembed] dimension changed mid-run (${dim} -> ${vec.length}); aborting to avoid a mixed index.`);
      process.exit(1);
    }
    d.embedding = vec;
    if (++done % 100 === 0) process.stdout.write(`\r[reembed] ${done}/${docs.length}`);
  }

  fs.writeFileSync(STORE, JSON.stringify(docs));
  console.log(`\n[reembed] Re-embedded ${docs.length} chunks at dim=${dim}. Rebuild the graph next (npm run rag:graph).`);
}

main().catch(e => { console.error('[reembed] error:', e.message); process.exit(1); });
