// @ts-check
// AI-Vaidya — preload.js | MediVault Platform
// ==============================================
// Service boot (Phase 11.12, AI-12): everything retrieval reads from disk is read here,
// asynchronously, before the service accepts requests — the chunk store by the search
// worker, the knowledge graph, the RAPTOR summaries and the embedding cache. No request
// then reads a file synchronously. A store that cannot be read does not stop the service:
// retrieval reports itself unavailable and answers say so.

const { vectorStore } = require('./vector_store');

/** @returns {Promise<{ chunks: number | null }>} */
async function preloadRag() {
  const [chunks] = await Promise.all([
    vectorStore.startWorker().catch((err) => {
      console.error('[ai-vaidya] knowledge store not loaded:', err?.name || 'Error');
      return null;
    }),
    require('./graph/graph_store').preload(),
    require('./raptor/raptor_store').preload(),
    require('./embeddings').preloadDiskCache(),
  ]);
  return { chunks };
}

module.exports = { preloadRag };
