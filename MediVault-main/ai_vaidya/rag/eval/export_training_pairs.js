// AI-Vaidya — export_training_pairs.js | MediVault Platform
// ============================================================
// Export contrastive training pairs for embedding fine-tuning (Roadmap Part B,
// priority 2 — the highest ML gain). Implements the "synthetic bootstrap +
// hard-negative mining" recipe:
//
//   1. For each chunk, synthesise a question it answers  → (query, positive).
//   2. Retrieve for that query; the top-ranked chunks that are NOT from the
//      positive's source are mined as HARD NEGATIVES (top-ranked-but-wrong —
//      these matter more than more positives).
//
// Output: ai_vaidya/rag/eval/training_pairs.jsonl — one JSON object per line:
//   { "query": ..., "positive": ..., "negatives": [ ... ] }
// Directly consumable by sentence-transformers MultipleNegativesRankingLoss.
//
//   node ai_vaidya/rag/eval/export_training_pairs.js [--n=500]
//
// ALWAYS sample-review with a clinician before training (per the roadmap).

require('../../config/load_env');
const fs = require('fs');
const path = require('path');
const { vectorStore } = require('../vector_store');
const { hybridRetrieve } = require('../retriever');
const { allowedAudiencesForPortal } = require('../../config/rag_config');

const OUT_FILE = path.join(__dirname, 'training_pairs.jsonl');
const N = Number((process.argv.find(a => a.startsWith('--n=')) || '--n=500').split('=')[1]);
const MAX_NEG = Number(process.env.AIVAIDYA_TRAIN_NEG || 3);

function syntheticQuery(chunk) {
  const heading = (chunk.metadata?.heading_path || []).filter(Boolean).slice(-1)[0];
  if (heading && heading.length > 3) {
    return `What does the guidance say about ${heading.replace(/\(.*?\)/g, '').trim().toLowerCase()}?`;
  }
  const concepts = chunk.metadata?.concepts || [];
  if (concepts.length) return `Tell me about ${concepts[0].replace(/_/g, ' ')}`;
  const firstLine = (chunk.content || '').split('\n').find(l => l.trim().length > 15) || chunk.content;
  return firstLine.replace(/[#*-]/g, '').trim().slice(0, 80);
}

async function main() {
  vectorStore._ensureLoaded();
  const docs = vectorStore.documents.filter(d => !d.metadata?.patient_id);
  if (docs.length === 0) {
    console.error('[trainpairs] Store empty — run sources.js --reset first.');
    process.exit(2);
  }

  const out = fs.createWriteStream(OUT_FILE);
  let written = 0;

  for (const chunk of docs) {
    if (written >= N) break;
    const query = syntheticQuery(chunk);
    const audiences = allowedAudiencesForPortal(
      chunk.metadata?.audience === 'patient' ? 'patient' : 'doctor'
    );

    // Retrieve and mine hard negatives: top-ranked chunks from a DIFFERENT
    // source than the positive.
    let negatives = [];
    try {
      const hits = await hybridRetrieve(query, 10, { dense: 0.6, sparse: 0.4 }, { audiences });
      negatives = hits
        .filter(h => h.metadata?.source && h.metadata.source !== chunk.metadata?.source)
        .slice(0, MAX_NEG)
        .map(h => h.content);
    } catch { /* negatives optional */ }

    out.write(JSON.stringify({
      query,
      positive: chunk.content,
      negatives,
      source: chunk.metadata?.source,
      audience: chunk.metadata?.audience,
    }) + '\n');
    written++;
  }

  out.end();
  console.log(`[trainpairs] Wrote ${written} training pairs → ${path.relative(process.cwd(), OUT_FILE)}`);
  console.log('[trainpairs] Format: {query, positive, negatives[]} — sentence-transformers MNRL.');
  console.log('[trainpairs] ⚠️  Sample-review with a clinician before training.');
}

main().catch(err => { console.error('[trainpairs] Failed:', err.message); process.exit(1); });
