// @ts-check
// AI-Vaidya — clean_corpus.js | MediVault Platform
// =================================================
// One-off repair of the stored knowledge chunks (Phase 11.9):
//   D-5  removes the markup fragments (`span class="qt0" … /span`) that the old fetcher left in
//        source names, heading paths, context prefixes and text — they showed in citations;
//   D-7  corrects the embedding-model tag (chunks said "local-feature-hash-384" although the
//        sentence-transformers model produced their vectors).
// A chunk whose embedded text changed is marked `needs_reembed`: its vector was computed from
// the dirty text, so run `npm run rag:reembed` with the embedding service up afterwards.
// The original store is kept as store.json.bak-<timestamp>.
//
//   npm run rag:clean -w services/ai-vaidya [-- --dry-run]

require('../config/load_env');
const fs = require('node:fs');
const path = require('node:path');
const { stripFragments } = require('./knowledge_base/fetchers/_util');
const { RAG_VERSIONS } = require('../config/rag_config');

/** Only values that actually carry a fragment or an escaped entity are touched. */
const DIRTY = /span\s+class="|(^|\s)\/span(?=[\s:.,;)]|$)|<\/?[a-z]|&(lt|gt|amp|quot|apos|#39);|(^|\s)\/?(p|ul|li|em|strong)(?=[\s:.,;)]|$)/im;
/** @param {string} v @param {boolean} medline */
const fix = (v, medline) => (DIRTY.test(v) ? stripFragments(v, { medline }) : v);

/**
 * Cleans one chunk in place; returns what changed.
 * @param {any} d
 * @param {string} embeddingModel
 */
function cleanChunk(d, embeddingModel) {
  const m = (d.metadata ??= {});
  const medline = /medlineplus/i.test(`${m.source ?? ''} ${m.source_name ?? ''}`);
  let metadata = false;
  for (const k of ['source_name', 'context_prefix', 'title']) {
    if (typeof m[k] === 'string') {
      const v = fix(m[k], medline);
      if (v !== m[k]) (m[k] = v), (metadata = true);
    }
  }
  if (Array.isArray(m.heading_path)) {
    const v = m.heading_path.map((h) => (typeof h === 'string' ? fix(h, medline) : h));
    if (JSON.stringify(v) !== JSON.stringify(m.heading_path)) (m.heading_path = v), (metadata = true);
  }
  let text = false;
  for (const k of ['content', 'embed_text']) {
    if (typeof d[k] === 'string') {
      const v = fix(d[k], medline);
      if (v !== d[k]) (d[k] = v), (text = true);
    }
  }
  if (text) d.needs_reembed = true;
  let retagged = false;
  if (m.embedding_model && m.embedding_model !== embeddingModel && /local-feature-hash/.test(m.embedding_model) && !/^local:/.test(embeddingModel)) {
    m.embedding_model = embeddingModel;
    retagged = true;
  }
  return { metadata, text, retagged };
}

if (require.main === module) {
  const dir = require('../config/paths').VECTOR_DB_DIR;
  const file = path.join(dir, 'store.json');
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- the configured store
  const docs = JSON.parse(fs.readFileSync(file, 'utf8'));
  const counts = { chunks: docs.length, metadata: 0, text: 0, retagged: 0 };
  for (const d of docs) {
    const c = cleanChunk(d, RAG_VERSIONS.embeddingModel);
    counts.metadata += Number(c.metadata);
    counts.text += Number(c.text);
    counts.retagged += Number(c.retagged);
  }
  console.log(`[clean_corpus] ${JSON.stringify(counts)} → tag ${RAG_VERSIONS.embeddingModel}`);
  if (!process.argv.includes('--dry-run')) {
    const backup = `${file}.bak-${Date.now()}`;
    fs.copyFileSync(file, backup);
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the configured store
    fs.writeFileSync(file, JSON.stringify(docs));
    console.log(`[clean_corpus] written; original kept as ${path.basename(backup)}. Chunks to re-embed: ${counts.text} (npm run rag:reembed)`);
  }
}

module.exports = { cleanChunk };
