// AI-Vaidya — build_raptor.js | MediVault Platform
// ==================================================
// RAPTOR hierarchical summarisation (Roadmap A8). Clusters the corpus, has an
// LLM summarise each cluster, and writes those summaries to a SEPARATE index
// (raptor_summaries.json). The retriever fuses them in only for BROAD/overview
// queries, so specific queries still retrieve precise leaf chunks (preserving
// citation precision) while broad questions gain overview nodes — exactly the
// "right level of abstraction" the roadmap calls for.
//
//   node ai_vaidya/rag/raptor/build_raptor.js
//
// Clustering here is by source document (each guideline is a natural cluster);
// a second level summarises those into per-audience domain overviews.
//
// SAFETY: a summary inherits the MOST RESTRICTIVE audience of its cluster, so a
// clinician-depth cluster never produces a patient-visible summary (A12).

require('../../config/load_env');
const fs = require('fs');
const path = require('path');
const { vectorStore } = require('../vector_store');
const { getEmbedding } = require('../embeddings');
const { callLLM } = require('../../core/llm_client');
const { normalizeConcepts } = require('../../utils/medical_ner');
const { buildContextPrefix } = require('../knowledge_base/ingest');
const { RAG_VERSIONS, AUDIENCE } = require('../../config/rag_config');

const OUT_FILE = path.join(process.env.VECTOR_DB_PATH || './ai_vaidya/vector_store', 'raptor_summaries.json');

const AUD_RANK = { [AUDIENCE.PATIENT]: 0, [AUDIENCE.BOTH]: 1, [AUDIENCE.CLINICIAN]: 2 };
const mostRestrictive = (audiences) =>
  audiences.reduce((acc, a) => (AUD_RANK[a] > AUD_RANK[acc] ? a : acc), AUDIENCE.PATIENT);

async function summarise(title, text, audience) {
  const persona = audience === AUDIENCE.PATIENT
    ? 'Write a plain-language overview a patient can understand. No dosing or clinical jargon.'
    : 'Write a concise clinical overview capturing the key recommendations, thresholds, and drug classes.';
  const { text: out } = await callLLM({
    systemPrompt: `You summarise medical guidance faithfully. ${persona} 4–6 sentences. Do not invent facts beyond the text.`,
    userMessage: `Title: ${title}\n\nContent:\n${text.slice(0, 6000)}\n\nSummary:`,
    maxTokens: 300,
    temperature: 0.2,
  });
  return (out || '').trim();
}

function summaryDoc(text, { title, source, audience, level }) {
  const prefix = buildContextPrefix(title, [`Level-${level} summary`]);
  return {
    content: text,
    embed_text: `${prefix} ${text}`,
    metadata: {
      source: `raptor_${source}`,
      source_name: `${title} (overview)`,
      doc_type: 'raptor_summary',
      audience,
      raptor_level: level,
      concepts: normalizeConcepts(`${title} ${text}`),
      context_prefix: prefix,
      corpus_version: RAG_VERSIONS.corpusVersion,
      index_version: RAG_VERSIONS.indexVersion,
      embedding_model: RAG_VERSIONS.embeddingModel,
      ingested_at: new Date().toISOString(),
      chunk_length: text.length,
    },
  };
}

async function main() {
  vectorStore._ensureLoaded();
  // Clean any legacy summaries that may have been added to the main store.
  vectorStore.removeByDocType('raptor_summary');

  const leaves = vectorStore.documents.filter(d =>
    !d.metadata?.patient_id && d.metadata?.doc_type !== 'raptor_summary');
  if (leaves.length === 0) { console.error('[raptor] No corpus chunks — run rag:ingest first.'); process.exit(2); }

  // ── Level 1: cluster by source document ──
  const bySource = new Map();
  for (const d of leaves) {
    const s = d.metadata.source || 'misc';
    if (!bySource.has(s)) bySource.set(s, []);
    bySource.get(s).push(d);
  }

  const level1 = [];
  for (const [source, chunks] of bySource) {
    const title = chunks[0].metadata.source_name || source;
    const audience = mostRestrictive(chunks.map(c => c.metadata.audience || AUDIENCE.BOTH));
    const text = chunks.map(c => c.content).join('\n');
    try {
      const summary = await summarise(title, text, audience);
      if (summary.length < 40) continue;
      const doc = summaryDoc(summary, { title, source, audience, level: 1 });
      level1.push(doc);
      console.log(`[raptor] L1 summarised ${source} (${audience}, ${summary.length} chars)`);
    } catch (e) {
      console.warn(`[raptor] L1 failed for ${source}: ${e.message}`);
    }
  }

  // ── Level 2: domain overviews per audience (summary-of-summaries) ──
  const level2 = [];
  const byAudience = new Map();
  for (const d of level1) {
    const a = d.metadata.audience;
    if (!byAudience.has(a)) byAudience.set(a, []);
    byAudience.get(a).push(d);
  }
  for (const [audience, docs] of byAudience) {
    if (docs.length < 2) continue;
    const text = docs.map(d => `- ${d.metadata.source_name}: ${d.content}`).join('\n');
    try {
      const summary = await summarise(`MediVault ${audience} knowledge overview`, text, audience);
      if (summary.length < 40) continue;
      level2.push(summaryDoc(summary, { title: `MediVault ${audience} overview`, source: `domain_${audience}`, audience, level: 2 }));
      console.log(`[raptor] L2 domain overview for ${audience}`);
    } catch (e) {
      console.warn(`[raptor] L2 failed for ${audience}: ${e.message}`);
    }
  }

  const all = [...level1, ...level2];
  if (all.length === 0) { console.error('[raptor] No summaries produced (LLM unavailable?).'); process.exit(1); }

  // Embed each summary and persist to the SEPARATE summary index.
  const records = [];
  for (const d of all) {
    const embedding = await getEmbedding(d.embed_text, { strict: true });
    records.push({
      id: `raptor_${records.length}_${Math.random().toString(36).slice(2, 7)}`,
      content: d.content,
      embed_text: d.embed_text,
      embedding,
      metadata: d.metadata,
    });
  }
  fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
  fs.writeFileSync(OUT_FILE, JSON.stringify(records));
  console.log(`[raptor] Wrote ${level1.length} L1 + ${level2.length} L2 summaries → ${path.relative(process.cwd(), OUT_FILE)}`);
}

main().catch(err => { console.error('[raptor] Failed:', err.message); process.exit(1); });
