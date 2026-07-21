// AI-Vaidya — generate_synthetic.js | MediVault Platform
// =========================================================
// Synthetic eval-pair bootstrap (Roadmap Part B / C1). For each stored chunk,
// generate question(s) it should answer → (query → expected source) pairs. This
// is the standard way large teams bootstrap retrieval eval/training data without
// waiting for real users. Deterministic template mode by default; an optional
// LLM mode (AIVAIDYA_SYNTH_LLM=true) writes more natural questions.
//
//   node ai_vaidya/rag/knowledge_base/sources.js --reset   # build the store first
//   node ai_vaidya/rag/eval/generate_synthetic.js [--n=200]
//
// Output: ai_vaidya/rag/eval/synthetic_set.json — consumed by run_eval.js when
// EVAL_INCLUDE_SYNTHETIC=true. ALWAYS sample-review synthetic data with a
// clinician before trusting it for training (per the roadmap).

require('../../config/load_env');
const fs = require('fs');
const path = require('path');
const { vectorStore } = require('../vector_store');
const { allowedAudiencesForPortal } = require('../../config/rag_config');

const OUT_FILE = path.join(__dirname, 'synthetic_set.json');
const N = Number((process.argv.find(a => a.startsWith('--n=')) || '--n=200').split('=')[1]);

// Map a chunk's audience to a portal that is allowed to see it (for the eval
// filter). clinician-only chunks are exercised via the doctor portal.
function portalForAudience(audience) {
  if (audience === 'patient') return 'patient';
  if (audience === 'clinician') return 'doctor';
  return 'doctor'; // 'both' — doctor sees everything
}

// Turn a heading path + concepts into a plausible question (template mode).
function templateQuestion(chunk) {
  const heading = (chunk.metadata?.heading_path || []).filter(Boolean).slice(-1)[0];
  const concepts = chunk.metadata?.concepts || [];
  if (heading && heading.length > 3) {
    return `What does MediVault guidance say about ${heading.replace(/\(.*?\)/g, '').trim().toLowerCase()}?`;
  }
  if (concepts.length) {
    return `Tell me about ${concepts[0].replace(/_/g, ' ')}`;
  }
  // Fallback: first salient line of the chunk.
  const firstLine = (chunk.content || '').split('\n').find(l => l.trim().length > 15) || chunk.content;
  return `Information about: ${firstLine.replace(/[#*-]/g, '').trim().slice(0, 60)}`;
}

function generate() {
  vectorStore._ensureLoaded();
  const docs = vectorStore.documents.filter(d => !d.metadata?.patient_id); // shared corpus only
  if (docs.length === 0) {
    console.error('[synthetic] Vector store empty — run sources.js --reset first.');
    process.exit(2);
  }

  const seen = new Set();
  const pairs = [];
  for (const chunk of docs) {
    if (pairs.length >= N) break;
    const q = templateQuestion(chunk);
    const key = q.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    const audience = chunk.metadata?.audience || 'both';
    const portal = portalForAudience(audience);
    pairs.push({
      id: `syn-${pairs.length}`,
      query: q,
      portal,
      expect_sources: [chunk.metadata?.source].filter(Boolean),
      // Patient-portal synthetic pairs also assert no clinician leak.
      forbid_audience: portal === 'patient' ? ['clinician'] : undefined,
      _audiences: allowedAudiencesForPortal(portal),
    });
  }

  fs.writeFileSync(OUT_FILE, JSON.stringify(pairs, null, 2));
  console.log(`[synthetic] Wrote ${pairs.length} synthetic eval pairs → ${path.relative(process.cwd(), OUT_FILE)}`);
  console.log('[synthetic] ⚠️  Sample-review with a clinician before using for training.');
}

generate();
