// @ts-check
// AI-Vaidya — reembed.js | MediVault Platform
// =============================================
// Recompute stored chunks' vectors in place with the configured embedder. Content and
// metadata are kept; only the vector (and its model tag) changes.
//
//   npm run rag:reembed                 chunks marked `needs_reembed` (by rag:clean)
//   npm run rag:reembed -- --all        every chunk (e.g. after switching model)
//
// Guards (Phase 11.9, D-5):
//   • the store's vectors must come from the configured model, unless --all replaces them
//     all — a partial run must never mix two vector spaces;
//   • every new vector must have the store's dimension;
//   • the store is written to a temporary file and renamed, so an interrupted run leaves
//     the previous store intact.

const fs = require('fs');
const path = require('path');

/**
 * @typedef {{ embed_text?: string, content: string, embedding?: number[], needs_reembed?: boolean,
 *   metadata?: Record<string, any> }} StoredChunk
 */

/**
 * @param {StoredChunk[]} docs
 * @param {(text: string) => Promise<number[]>} embed
 * @param {{ all?: boolean, model: string }} opts
 * @returns {Promise<{ reembedded: number, dim: number | null }>}
 */
async function reembedDocs(docs, embed, { all = false, model }) {
  const targets = all ? docs : docs.filter((d) => d.needs_reembed);
  if (!all) {
    const others = [...new Set(docs.map((d) => d.metadata?.embedding_model).filter(Boolean))];
    if (others.some((m) => m !== model))
      throw new Error(`stored vectors come from ${others.join(', ')}, not ${model}; re-embed everything with --all`);
  }
  const keep = docs.find((d) => !targets.includes(d) && Array.isArray(d.embedding));
  let dim = keep?.embedding?.length ?? null;
  // Vectors are computed first and applied only when all succeeded, so a failure changes nothing.
  /** @type {number[][]} */
  const vectors = [];
  for (const d of targets) {
    const vec = await embed(d.embed_text || d.content);
    if (dim === null) dim = vec.length;
    else if (vec.length !== dim) throw new Error(`dimension ${vec.length} differs from the store's ${dim}`);
    vectors.push(vec);
    if (vectors.length % 100 === 0) process.stdout.write(`\r[reembed] ${vectors.length}/${targets.length}`);
  }
  targets.forEach((d, i) => {
    d.embedding = vectors[i];
    delete d.needs_reembed;
    d.metadata = { ...d.metadata, embedding_model: model };
  });
  return { reembedded: targets.length, dim };
}

/** @param {string} file @param {unknown} data */
function writeAtomically(file, data) {
  const tmp = `${file}.tmp-${process.pid}`;
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- CLI tool: the store file under VECTOR_DB_DIR
  fs.writeFileSync(tmp, JSON.stringify(data));
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- CLI tool: the store file under VECTOR_DB_DIR
  fs.renameSync(tmp, file);
}

async function main() {
  require('../config/load_env');
  const { getEmbedding } = require('./embeddings');
  const { RAG_VERSIONS } = require('../config/rag_config');
  const store = path.join(require('../config/paths').VECTOR_DB_DIR, 'store.json');
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- CLI tool: the store file under VECTOR_DB_DIR
  if (!fs.existsSync(store)) {
    console.error('[reembed] no store.json');
    process.exit(2);
  }
  /** @type {StoredChunk[]} */
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- CLI tool: the store file under VECTOR_DB_DIR
  const docs = JSON.parse(fs.readFileSync(store, 'utf8'));
  const all = process.argv.includes('--all');
  const model = RAG_VERSIONS.embeddingModel;
  if (model.startsWith('local:')) {
    console.error('[reembed] the configured embedder is the local hash fallback; set AIVAIDYA_EMBED_PROVIDER');
    process.exit(2);
  }
  const { reembedded, dim } = await reembedDocs(docs, (t) => getEmbedding(t, { strict: true }), { all, model });
  if (reembedded === 0) {
    console.log('[reembed] nothing to re-embed');
    return;
  }
  writeAtomically(store, docs);
  console.log(`\n[reembed] re-embedded ${reembedded} of ${docs.length} chunks with ${model} (dim ${dim}).`);
}

if (require.main === module)
  main().catch((e) => {
    console.error('[reembed] error:', e.message);
    process.exit(1);
  });

module.exports = { reembedDocs, writeAtomically };
