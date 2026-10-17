// AI-Vaidya — rag_config.js | MediVault Platform
// =================================================
// Single source of truth for RAG versioning + audience policy (Roadmap Part D).
//
// The five-way versioning from the roadmap is recorded on every response so any
// historical answer is fully reproducible. corpus/index/embedding versions live
// here; prompt/generation versions live with their respective modules.
//
// Bump CORPUS_VERSION whenever knowledge sources change; bump INDEX_VERSION
// whenever chunking/embedding logic changes (both require a re-ingest).

const EMBED_PROVIDER = (process.env.AIVAIDYA_EMBED_PROVIDER || 'local').toLowerCase();
const EMBED_MODEL = EMBED_PROVIDER === 'gemini'
  ? (process.env.AIVAIDYA_GEMINI_EMBED_MODEL || 'gemini-embedding-001')
  : EMBED_PROVIDER === 'huggingface'
    ? (process.env.AIVAIDYA_EMBED_MODEL || 'pritamdeka/S-PubMedBert-MS-MARCO')
    : EMBED_PROVIDER === 'st'
      // The model the sentence-transformers service serves (D-7: chunks were tagged as the
      // local hash embedder although the fine-tuned bge model produced their vectors).
      ? String(process.env.AIVAIDYA_ST_MODEL || 'BAAI/bge-small-en-v1.5').split(/[\\/]/).filter(Boolean).pop()
      : 'local-feature-hash-384';

const RAG_VERSIONS = {
  corpusVersion: 'corpus-2026.07-v2',        // bump on any source change
  indexVersion: 'index-v2-contextual',        // bump on chunking/embedding change
  embeddingModel: `${EMBED_PROVIDER}:${EMBED_MODEL}`,
};

// ─── Audience model (Roadmap A12 — hard architectural boundary) ────────────────
// Every knowledge chunk carries an `audience` tag. Retrieval filters by the
// portal's audience so clinician-depth content can never surface to a patient.
//
//   'patient'   → patient-safe lay content only
//   'clinician' → clinician-depth content (dosing, differentials, guidelines)
//   'both'      → safe for either audience (disease explanations, lab meanings)
//   'admin'     → operational/aggregate content only

const AUDIENCE = { PATIENT: 'patient', CLINICIAN: 'clinician', BOTH: 'both', ADMIN: 'admin' };

// Which chunk-audiences each PORTAL may retrieve. This is the retrieval-filter
// layer of the four-layer defence (index partition, filter, prompt, guardrail).
const PORTAL_ALLOWED_AUDIENCES = {
  patient: [AUDIENCE.PATIENT, AUDIENCE.BOTH],
  doctor: [AUDIENCE.PATIENT, AUDIENCE.BOTH, AUDIENCE.CLINICIAN],
  hospital: [AUDIENCE.PATIENT, AUDIENCE.BOTH, AUDIENCE.CLINICIAN],
  lab: [AUDIENCE.BOTH, AUDIENCE.CLINICIAN],
  researcher: [AUDIENCE.BOTH, AUDIENCE.CLINICIAN],
  admin: [AUDIENCE.ADMIN],
};

/**
 * Audience tags a given portal is permitted to retrieve.
 * Defaults to patient-safe only for unknown portals (fail-closed).
 */
function allowedAudiencesForPortal(portalId) {
  return PORTAL_ALLOWED_AUDIENCES[portalId] || [AUDIENCE.PATIENT, AUDIENCE.BOTH];
}

module.exports = {
  RAG_VERSIONS,
  AUDIENCE,
  PORTAL_ALLOWED_AUDIENCES,
  allowedAudiencesForPortal,
};
