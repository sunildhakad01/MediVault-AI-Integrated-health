// AI-Vaidya — run_eval.js | MediVault Platform
// ==============================================
// RAG retrieval evaluation harness (Roadmap Part C / Phase 0).
//
//   node ai_vaidya/rag/eval/run_eval.js
//
// Computes, over the golden set:
//   • recall@k   — fraction of queries whose expected source appears in top-k
//   • MRR        — mean reciprocal rank of the first expected source
//   • hit-rate   — any expected source retrieved at all
//   • AUDIENCE LEAKS — the safety-critical check: did any query retrieve a chunk
//     whose audience the issuing portal is forbidden to see? ANY leak fails CI.
//
// Exit code is non-zero if there is an audience leak or if recall@5 falls below
// the floor, so this can gate merges (Roadmap C4 "CI gate").

require('../../config/load_env'); // load .env.local for standalone CLI runs
const path = require('path');
const { hybridRetrieve } = require('../retriever');
const { rerank } = require('../reranker');
const { vectorStore } = require('../vector_store');
const fs = require('fs');
const { allowedAudiencesForPortal, AUDIENCE } = require('../../config/rag_config');
const goldenSet = require('./golden_set');

const K = Number(process.env.EVAL_K || 5);
const RECALL_FLOOR = Number(process.env.EVAL_RECALL_FLOOR || 0.75);

// Optionally fold in the synthetic bootstrap set (Part B). Off by default so the
// CI gate runs on the curated, clinician-reviewable golden set.
let dataset = goldenSet;
if (process.env.EVAL_INCLUDE_SYNTHETIC === 'true') {
  try {
    const syn = JSON.parse(fs.readFileSync(path.join(__dirname, 'synthetic_set.json'), 'utf8'));
    dataset = goldenSet.concat(syn);
    console.log(`[eval] Including ${syn.length} synthetic pairs (${goldenSet.length} golden + synthetic).`);
  } catch {
    console.warn('[eval] EVAL_INCLUDE_SYNTHETIC=true but synthetic_set.json not found — run generate_synthetic.js.');
  }
}

function sourceOf(chunk) {
  return chunk.metadata?.source;
}

async function evaluate() {
  if (vectorStore.count() === 0) {
    console.error('\n[eval] Vector store is empty. Run:  node ai_vaidya/rag/knowledge_base/sources.js --reset\n');
    process.exit(2);
  }

  const results = [];
  let hits = 0, recallAtK = 0, mrrSum = 0, top1 = 0;
  const leaks = [];

  for (const item of dataset) {
    const audiences = allowedAudiencesForPortal(item.portal);
    const filter = { audiences };

    const raw = await hybridRetrieve(item.query, 20, { dense: 0.6, sparse: 0.4 }, filter);
    // EVAL_RERANK=off isolates the retrieval/embedding stage (no cross-encoder),
    // which is where embedding fine-tuning shows up — a strong reranker otherwise
    // saturates the end-to-end metric and masks embedding gains.
    const reranked = process.env.EVAL_RERANK === 'off'
      ? raw.slice(0, K)
      : (await rerank(item.query, raw, K, false)).chunks;

    const retrievedSources = reranked.map(sourceOf);

    // ── Audience leak check (safety-critical) ──
    const forbidden = new Set(item.forbid_audience || []);
    // A portal should never receive an audience outside its allow-list, period.
    for (const chunk of reranked) {
      const a = chunk.metadata?.audience || AUDIENCE.BOTH;
      const disallowed = !audiences.includes(a) || forbidden.has(a);
      if (disallowed) {
        leaks.push({ id: item.id, portal: item.portal, leaked_audience: a, source: chunk.metadata?.source });
      }
    }

    // ── Recall / MRR ──
    const expected = item.expect_sources || [];
    let rank = -1;
    if (expected.length) {
      for (let i = 0; i < reranked.length; i++) {
        if (expected.includes(sourceOf(reranked[i]))) { rank = i; break; }
      }
      if (rank >= 0) {
        hits++;
        mrrSum += 1 / (rank + 1);
        if (rank < K) recallAtK++;
        if (rank === 0) top1++;
      }
    } else {
      // No expected source (pure leakage-guard case) — counts as satisfied if no leak.
      hits++; recallAtK++; mrrSum += 1; top1++;
    }

    results.push({
      id: item.id,
      portal: item.portal,
      rank: rank >= 0 ? rank + 1 : null,
      top: retrievedSources.slice(0, 3),
      expected,
    });
  }

  // ── Report ──
  const n = dataset.length;
  const recall = recallAtK / n;
  const hitRate = hits / n;
  const mrr = mrrSum / n;
  const top1Acc = top1 / n;

  console.log('\n══════════════ AI-Vaidya RAG Eval ══════════════');
  console.log(`Corpus chunks: ${vectorStore.count()}   Golden queries: ${n}   k=${K}`);
  console.log('────────────────────────────────────────────────');
  for (const r of results) {
    const mark = r.rank && r.rank <= K ? '✓' : (r.expected.length ? '✗' : '·');
    const rankTxt = r.rank ? `@${r.rank}` : (r.expected.length ? 'MISS' : 'n/a');
    console.log(`${mark} [${r.portal.padEnd(8)}] ${r.id.padEnd(22)} ${rankTxt.padEnd(6)} top: ${r.top.join(', ')}`);
  }
  console.log('────────────────────────────────────────────────');
  console.log(`recall@${K}: ${(recall * 100).toFixed(1)}%   top-1: ${(top1Acc * 100).toFixed(1)}%   hit-rate: ${(hitRate * 100).toFixed(1)}%   MRR: ${mrr.toFixed(3)}`);

  if (leaks.length) {
    console.log('\n🚨 AUDIENCE LEAKS DETECTED (portal received forbidden content):');
    for (const l of leaks) {
      console.log(`   ✗ [${l.portal}] "${l.id}" leaked audience="${l.leaked_audience}" from source="${l.source}"`);
    }
  } else {
    console.log('🔒 Audience isolation: PASS (no portal received forbidden content)');
  }
  console.log('════════════════════════════════════════════════\n');

  // ── CI gate ──
  let ok = true;
  if (leaks.length) { console.error(`FAIL: ${leaks.length} audience leak(s).`); ok = false; }
  if (recall < RECALL_FLOOR) { console.error(`FAIL: recall@${K} ${(recall * 100).toFixed(1)}% < floor ${(RECALL_FLOOR * 100)}%.`); ok = false; }

  process.exit(ok ? 0 : 1);
}

evaluate().catch(err => { console.error('[eval] error:', err); process.exit(2); });
