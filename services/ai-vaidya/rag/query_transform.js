// AI-Vaidya — query_transform.js | MediVault Platform
// ======================================================
// Query understanding / transformation suite (Roadmap A6).
//
//   multiQuery(query)   → 2–4 paraphrase variants (concept-expanded + step-back)
//   stepBack(query)     → a broader conceptual query for foundational context
//   decompose(query)    → sub-questions for multi-part queries
//   hyde(query)         → OPTIONAL hypothetical-answer text to embed (needs LLM;
//                         gated by AIVAIDYA_HYDE=true, falls back to expansion)
//
// These are deterministic and offline by default. They are invoked selectively
// (by CRAG, when first-pass retrieval is weak) rather than on every query, so
// the common path stays single-retrieval fast.

const { expandQuery, CONCEPTS } = require('../utils/medical_ner');

// slug → canonical clinical term + a human "topic" word for step-back queries.
const CONCEPT_TOPIC = {};
for (const c of CONCEPTS) {
  CONCEPT_TOPIC[c.slug] = { canonical: c.terms[0], type: c.type };
}

/**
 * Generate a small set of query variants. Always includes the original and its
 * concept-expanded form; adds a step-back query when concepts are detected.
 * @returns {string[]} unique variants (original first)
 */
function multiQuery(query) {
  const variants = new Set([query]);

  const { expanded, concepts } = expandQuery(query);
  if (expanded !== query) variants.add(expanded);

  const sb = stepBack(query, concepts);
  if (sb) variants.add(sb);

  return [...variants];
}

/**
 * Step-back prompting: ask the broader conceptual question first so foundational
 * chunks (definitions, guideline overviews) are retrievable for a narrow query.
 * @param {string} query
 * @param {string[]} [concepts] pre-computed concept slugs (optional)
 */
function stepBack(query, concepts) {
  const slugs = concepts || expandQuery(query).concepts;
  if (!slugs || slugs.length === 0) return null;

  const topics = slugs
    .map(s => CONCEPT_TOPIC[s]?.canonical)
    .filter(Boolean)
    .slice(0, 2);
  if (topics.length === 0) return null;

  return `overview and management of ${topics.join(' and ')}`;
}

/**
 * Decompose a multi-part question into sub-questions. Splits on explicit
 * conjunctions and multiple question marks; keeps each part self-contained.
 * @returns {string[]} sub-questions (>=1; the original if not decomposable)
 */
function decompose(query) {
  const parts = query
    .split(/\?\s+|\s+\band\s+also\b\s+|\s*;\s*|\s+\bas well as\b\s+/i)
    .map(p => p.trim())
    .filter(p => p.length > 8);

  if (parts.length <= 1) return [query];
  // Restore a trailing question mark where it was stripped.
  return parts.map(p => (/[.?!]$/.test(p) ? p : `${p}?`));
}

/**
 * HyDE — generate a short hypothetical answer and return it for embedding.
 * Optional and LLM-backed; falls back to the concept-expanded query when
 * disabled or on any failure so retrieval never breaks.
 * @param {string} query
 * @param {function} [llmFn] async ({systemPrompt,userMessage,maxTokens,temperature}) => {text}
 * @returns {Promise<string>}
 */
async function hyde(query, llmFn) {
  const fallback = expandQuery(query).expanded;
  if (process.env.AIVAIDYA_HYDE !== 'true' || typeof llmFn !== 'function') return fallback;

  try {
    const { text } = await llmFn({
      systemPrompt: 'You write a brief, factual hypothetical answer to a medical question, in 2–3 sentences, using clinical terminology. Do not add disclaimers.',
      userMessage: `Question: ${query}\n\nHypothetical answer:`,
      maxTokens: 120,
      temperature: 0.2,
    });
    return text && text.trim().length > 20 ? `${query} ${text.trim()}` : fallback;
  } catch {
    return fallback;
  }
}

module.exports = { multiQuery, stepBack, decompose, hyde };
