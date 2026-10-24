// @ts-check
// AI-Vaidya — search_worker.js | MediVault Platform
// ==================================================
// The corpus scan, off the service's event loop (Phase 11.12, AI-12). The worker reads the
// chunk store itself (asynchronously, so even parsing 15 MB of JSON never stalls requests)
// and answers dense and sparse searches with the same filters as in-process retrieval
// (rag/search_core.js). Messages:
//   { type: 'load', file }                      → { type: 'loaded', count } | { type: 'load_failed' }
//   { type: 'search', id, kind, args }          → { type: 'result', id, hits } | { type: 'error', id }
//     kind 'dense' [embedding, topK, filter] · 'sparse' [query, topK, filter] · 'ids' [ids, 0, filter]

const { parentPort } = require('node:worker_threads');
const { readFile } = require('node:fs/promises');
const { applyFilters, denseSearch, sparseSearch } = require('./search_core');

if (!parentPort) throw new Error('search_worker.js runs only as a worker thread');
const port = parentPort;

/** @type {import('./search_core').Chunk[]} */
let docs = [];

port.on('message', async (/** @type {any} */ msg) => {
  if (msg?.type === 'load') {
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- the store file the service configured (VECTOR_DB_DIR), sent by the parent thread
      const raw = await readFile(msg.file, 'utf8');
      const parsed = JSON.parse(raw);
      docs = Array.isArray(parsed) ? parsed : [];
      port.postMessage({ type: 'loaded', count: docs.length });
    } catch (err) {
      // A missing store is an empty corpus; anything else is reported (never the content).
      if (/** @type {NodeJS.ErrnoException} */ (err)?.code === 'ENOENT') {
        docs = [];
        port.postMessage({ type: 'loaded', count: 0 });
      } else port.postMessage({ type: 'load_failed', reason: /** @type {Error} */ (err)?.name || 'Error' });
    }
    return;
  }
  if (msg?.type === 'search') {
    try {
      const [q, topK, filter] = msg.args;
      let hits;
      if (msg.kind === 'dense') hits = denseSearch(docs, q, topK, filter);
      else if (msg.kind === 'sparse') hits = sparseSearch(docs, q, topK, filter);
      else if (msg.kind === 'ids') {
        const ids = new Set(q);
        hits = applyFilters(
          docs.filter((d) => ids.has(d.id)),
          filter,
        ).map((d) => ({ id: d.id, content: d.content, metadata: d.metadata }));
      } else throw new TypeError('unknown search kind');
      port.postMessage({ type: 'result', id: msg.id, hits });
    } catch (err) {
      port.postMessage({ type: 'error', id: msg.id, reason: /** @type {Error} */ (err)?.name || 'Error' });
    }
  }
});
