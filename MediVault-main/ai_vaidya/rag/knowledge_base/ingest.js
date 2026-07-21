// AI-Vaidya — ingest.js | MediVault Platform
// ============================================
// Document ingestion pipeline: text/PDF → structure-aware chunk →
// contextual prefix → enrich (concepts) → embed → store.
//
// Roadmap alignment:
//   A2  Contextual Retrieval — each chunk is prefixed with a short context line
//       ("From <doc> — <heading path>: …") before embedding, so a chunk like
//       "halve the dose in renal impairment" carries which drug/section it's from.
//   A2  Structure-aware, hierarchical splitting with heading-path capture.
//   A3  Medical concept normalisation stored on every chunk.
//   D   corpus/index/embedding versioning stamped on every chunk.

const { vectorStore } = require('../vector_store');
const { normalizeConcepts } = require('../../utils/medical_ner');
const { RAG_VERSIONS, AUDIENCE } = require('../../config/rag_config');

// ─── Chunking strategies ─────────────────────────────────────────────────────

/**
 * Recursive character splitter with overlap.
 */
function recursiveChunk(text, chunkSize = 400, overlap = 80) {
  const chunks = [];
  let start = 0;

  while (start < text.length) {
    let end = start + chunkSize;

    // Try to break at a sentence boundary
    if (end < text.length) {
      const breakPoints = ['. ', '.\n', '\n\n', '\n', ' '];
      for (const bp of breakPoints) {
        const idx = text.lastIndexOf(bp, end);
        if (idx > start + chunkSize * 0.5) {
          end = idx + bp.length;
          break;
        }
      }
    }

    chunks.push(text.slice(start, Math.min(end, text.length)).trim());
    start = end - overlap;
  }

  return chunks.filter(c => c.length > 20);
}

/**
 * Structure-aware split by markdown headers (# / ## / ###), capturing the
 * heading path for each resulting chunk. A table (lines with `|` or `- `
 * bullets under a heading) is never split from its heading — the whole section
 * is kept together unless it is very large, then sub-chunked while re-attaching
 * the heading so a dose is never divorced from its drug.
 *
 * @returns {Array<{ text: string, headingPath: string[] }>}
 */
function chunkByHeaders(text) {
  const lines = text.split('\n');
  const out = [];

  // Track the current heading stack: index 0 = H1, 1 = H2, 2 = H3
  const headingStack = [];
  let buffer = [];
  let bufferPath = [];

  const flush = () => {
    const body = buffer.join('\n').trim();
    if (body.length >= 30) {
      const path = bufferPath.slice();
      if (body.length > 600) {
        // Sub-chunk large sections, re-attaching the heading path to each piece.
        for (const piece of recursiveChunk(body, 420, 80)) {
          out.push({ text: piece, headingPath: path });
        }
      } else {
        out.push({ text: body, headingPath: path });
      }
    }
    buffer = [];
  };

  for (const line of lines) {
    const m = line.match(/^(#{1,3})\s+(.*)$/);
    if (m) {
      flush();
      const level = m[1].length; // 1..3
      headingStack.length = level - 1; // pop deeper levels
      headingStack[level - 1] = m[2].trim();
      bufferPath = headingStack.filter(Boolean).slice();
      buffer.push(line);
    } else {
      buffer.push(line);
    }
  }
  flush();

  if (out.length === 0) {
    return recursiveChunk(text, 400, 80).map(t => ({ text: t, headingPath: [] }));
  }
  return out;
}

/**
 * Chunk a patient record by SOAP sections or date entries.
 * @returns {Array<{ text: string, headingPath: string[] }>}
 */
function chunkPatientRecord(text) {
  const soapPattern = /\b(Subjective|Objective|Assessment|Plan|Chief Complaint|HPI|PMH|Medications|Allergies|Vitals|Labs|Impression|Follow-up)\b/i;
  let pieces;
  if (soapPattern.test(text)) {
    pieces = text
      .split(/\n(?=\s*(Subjective|Objective|Assessment|Plan|Chief Complaint|HPI|PMH|Medications|Allergies|Vitals|Labs|Impression|Follow-up)\s*:)/i)
      .filter(s => s && s.trim().length > 20);
  } else if (/\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4}/.test(text)) {
    pieces = recursiveChunk(text, 300, 60);
  } else {
    pieces = recursiveChunk(text, 400, 80);
  }
  return pieces.map(t => ({ text: (typeof t === 'string' ? t : String(t)).trim(), headingPath: [] }));
}

// ─── Contextual Retrieval (A2) ─────────────────────────────────────────────────

/**
 * Build the short context line prepended to a chunk before embedding.
 * Deterministic (offline, zero-cost) — captures most of the Contextual
 * Retrieval win without an LLM call. If an LLM context generator is later
 * added, this becomes the fallback.
 */
function buildContextPrefix(sourceName, headingPath) {
  const doc = sourceName || 'MediVault knowledge base';
  const path = (headingPath || []).filter(Boolean).join(' › ');
  return path ? `From ${doc} — ${path}:` : `From ${doc}:`;
}

// ─── Ingestion functions ─────────────────────────────────────────────────────

/**
 * Ingest plain text with metadata.
 * @param {string} text
 * @param {object} metadata - { source, source_name, doc_type, audience, data_type,
 *                              patient_id?, specialty?, ... }
 */
async function ingestText(text, metadata = {}) {
  if (!text || text.trim().length < 10) return 0;

  const docType = metadata.doc_type || 'general';
  let pieces;

  if (docType === 'patient_record') {
    pieces = chunkPatientRecord(text);
  } else if (docType === 'research_abstract') {
    pieces = [{ text: text.trim(), headingPath: [] }];
  } else if (docType === 'guideline' || text.includes('## ') || text.includes('# ')) {
    pieces = chunkByHeaders(text);
  } else {
    pieces = recursiveChunk(text, 400, 80).map(t => ({ text: t, headingPath: [] }));
  }

  // Patient records are always clinician/patient-scoped PHI, never shared corpus.
  const audience = metadata.audience
    || (docType === 'patient_record' ? AUDIENCE.CLINICIAN : AUDIENCE.BOTH);

  const docs = pieces.map((piece, i) => {
    const contextPrefix = buildContextPrefix(metadata.source_name || metadata.source, piece.headingPath);
    // embed_text = context + content (A2). Display/citation uses raw content.
    const embedText = `${contextPrefix} ${piece.text}`;
    const concepts = normalizeConcepts(`${piece.headingPath.join(' ')} ${piece.text}`);

    return {
      content: piece.text,
      embed_text: embedText,
      metadata: {
        ...metadata,
        audience,
        heading_path: piece.headingPath,
        context_prefix: contextPrefix,
        concepts,
        chunk_index: i,
        corpus_version: metadata.corpus_version || RAG_VERSIONS.corpusVersion,
        index_version: RAG_VERSIONS.indexVersion,
        embedding_model: RAG_VERSIONS.embeddingModel,
        ingested_at: new Date().toISOString(),
        chunk_length: piece.text.length,
      },
    };
  });

  await vectorStore.addDocuments(docs);
  console.log(`[ingest] Added ${docs.length} chunks from "${metadata.source || 'unknown'}" (audience=${audience})`);
  return docs.length;
}

/**
 * Ingest a patient record object.
 * Formats the structured record into text before ingesting.
 */
async function ingestPatientRecord(record, patientId) {
  if (!record || !patientId) return;

  const sections = [];

  if (record.conditions?.length) {
    sections.push(`Active Conditions:\n${record.conditions.map(c => `- ${c.name || c}`).join('\n')}`);
  }
  if (record.medications?.length) {
    sections.push(`Current Medications:\n${record.medications.map(m => `- ${m.name} ${m.dose || ''} ${m.frequency || ''}`).join('\n')}`);
  }
  if (record.allergies?.length) {
    sections.push(`Allergies: ${record.allergies.join(', ')}`);
  }
  if (record.lab_results?.length) {
    const labs = record.lab_results.map(l => `${l.test_name}: ${l.value} ${l.unit || ''} (${l.date || 'recent'})`).join('\n');
    sections.push(`Lab Results:\n${labs}`);
  }
  if (record.vitals?.length) {
    const vitals = record.vitals.map(v => `${v.type}: ${v.value} ${v.unit || ''} (${v.date || 'recent'})`).join('\n');
    sections.push(`Vitals:\n${vitals}`);
  }
  if (record.notes) {
    sections.push(`Clinical Notes:\n${record.notes}`);
  }

  const text = sections.join('\n\n');
  if (!text.trim()) return;

  await ingestText(text, {
    source: `patient_record_${patientId}`,
    source_name: 'Patient Record',
    doc_type: 'patient_record',
    audience: AUDIENCE.CLINICIAN,
    patient_id: patientId,
    record_date: record.date || new Date().toISOString(),
  });
}

/**
 * Ingest a PDF file (accepts pre-extracted text).
 * For production, integrate a layout-aware parser (Roadmap A1).
 */
async function ingestPDF(textContent, metadata = {}) {
  await ingestText(textContent, { ...metadata, doc_type: metadata.doc_type || 'document' });
}

module.exports = {
  ingestText, ingestPDF, ingestPatientRecord,
  recursiveChunk, chunkByHeaders, buildContextPrefix,
};
