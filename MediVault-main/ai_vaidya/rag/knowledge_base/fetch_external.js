// AI-Vaidya — fetch_external.js | MediVault Platform
// ====================================================
// External corpus ingestion runner (Roadmap Part E). Pulls from authoritative
// FREE public APIs (no key required) and ingests them through the standard
// pipeline (chunk → contextual prefix → concepts → embed → store), tagged with
// full provenance and audience so portal policy still holds.
//
//   node ai_vaidya/rag/knowledge_base/fetch_external.js [source1,source2] [--limit=N]
//
// Sources implemented here (keyless): medlineplus, openfda, clinicaltrials, pubmed.
// Keyed sources (data.gov.in, AIKosh, ICD-11, LOINC, ...) are documented in
// EXTERNAL_SOURCES.md — provide the key, then add a fetcher on this same pattern.
//
// De-duplicates by content SHA-256 against what is already ingested (idempotent).

require('../../config/load_env');
const { vectorStore } = require('../vector_store');
const { ingestText } = require('./ingest');

const FETCHERS = {
  medlineplus: require('./fetchers/medlineplus'),
  openfda: require('./fetchers/openfda'),
  clinicaltrials: require('./fetchers/clinicaltrials'),
  pubmed: require('./fetchers/pubmed'),
  aikosh: require('./fetchers/aikosh'), // keyed — needs AIKOSH_* env (see EXTERNAL_SOURCES.md)
};

function alreadyIngestedHashes() {
  vectorStore._ensureLoaded();
  const set = new Set();
  for (const d of vectorStore.documents) {
    if (d.metadata?.content_sha256) set.add(d.metadata.content_sha256);
  }
  return set;
}

async function main() {
  const args = process.argv.slice(2);
  const selected = (args.find(a => !a.startsWith('--')) || 'medlineplus,openfda,clinicaltrials,pubmed').split(',');
  const limit = Number((args.find(a => a.startsWith('--limit=')) || '--limit=0').split('=')[1]) || 0;

  const seen = alreadyIngestedHashes();
  let total = 0, skipped = 0;

  for (const id of selected) {
    const fetcher = FETCHERS[id.trim()];
    if (!fetcher) { console.warn(`[fetch] unknown source: ${id}`); continue; }

    console.log(`\n[fetch] === ${id} ===`);
    let docs;
    try { docs = await fetcher.fetchDocs(); }
    catch (e) { console.warn(`[fetch] ${id} failed: ${e.message}`); continue; }

    let ingested = 0;
    for (const doc of docs) {
      if (limit && ingested >= limit) break;
      const hash = doc.metadata?.content_sha256;
      if (hash && seen.has(hash)) { skipped++; continue; } // idempotent

      // Ingest through the standard pipeline (audience/provenance carried in metadata).
      const n = await ingestText(doc.text, doc.metadata);
      if (n > 0) { ingested++; total += n; if (hash) seen.add(hash); }
    }
    console.log(`[fetch] ${id}: ingested ${ingested} docs`);
  }

  console.log(`\n[fetch] Done. ${total} chunks added, ${skipped} duplicates skipped. Corpus now ${vectorStore.count()} chunks.`);
  console.log('[fetch] Next: rebuild the graph (npm run rag:graph) and re-run eval.');
}

main().catch(err => { console.error('[fetch] error:', err); process.exit(1); });
