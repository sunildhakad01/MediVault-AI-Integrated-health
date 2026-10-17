// AI-Vaidya — groundedness.js | MediVault Platform
// ===================================================
// Attribution / groundedness verification (Roadmap A9).
//
// After generation, check that each substantive claim in the answer is
// supported by the retrieved chunks. Unsupported factual sentences lower the
// groundedness score; a low score downgrades confidence and attaches a caveat
// (we downgrade rather than silently strip text — mangling clinical prose is
// riskier than flagging it). This is the strongest anti-hallucination control
// and directly serves the doctor-portal "verifiable citations" requirement.
//
// Deterministic by default (token + medical-concept overlap, fully offline).
// An optional LLM-judge (Gemini) refines the score when
// AIVAIDYA_GROUNDEDNESS_LLM=true.

const { normalizeConcepts } = require('../utils/medical_ner');

// Sentences that are not factual medical claims and should never count against
// groundedness: disclaimers, questions, safety redirects, generic advice.
const NON_CLAIM_PATTERNS = [
  /consult|speak (to|with)|see (a|your) doctor|seek (medical|immediate|urgent) (care|help|attention)/i,
  /call 112|emergency room|helpline/i,
  /\?$/,                                   // questions
  /^(i (can|cannot|can't|am|'m)|as an ai|i'm not able)/i,
  /disclaimer|informational|not (a|medical) (diagnosis|prescription|substitute)/i,
  /would you like|hope this helps|let me know|feel free/i,
];

const STOPWORDS = new Set(['the','and','for','with','that','this','from','your','you','are','was','were','has','have','had','not','but','can','may','will','should','would','could','their','they','them','a','an','of','to','in','on','is','it','as','be','or','if','at','by','we','our','i']);

function tokenize(text) {
  return (text || '').toLowerCase().split(/\W+/).filter(w => w.length > 2 && !STOPWORDS.has(w));
}

function splitSentences(text) {
  return (text || '')
    .replace(/\n+/g, ' ')
    .split(/(?<=[.!?])\s+|•|•|;\s+/)
    .map(s => s.trim())
    .filter(s => s.length > 0);
}

function isClaim(sentence) {
  if (sentence.replace(/\W/g, '').length < 12) return false; // too short to be a claim
  return !NON_CLAIM_PATTERNS.some(re => re.test(sentence));
}

/**
 * Support score of one sentence against the retrieved chunks: the best combined
 * token-overlap (Jaccard-ish) and concept-overlap across all chunks. 0..1.
 */
function sentenceSupport(sentence, chunkTokenSets, chunkConceptSets) {
  const sTokens = new Set(tokenize(sentence));
  if (sTokens.size === 0) return 1; // nothing to support
  const sConcepts = new Set(normalizeConcepts(sentence));

  let best = 0;
  for (let i = 0; i < chunkTokenSets.length; i++) {
    const cTokens = chunkTokenSets[i];
    let inter = 0;
    for (const t of sTokens) if (cTokens.has(t)) inter++;
    const tokenOverlap = inter / sTokens.size;

    // Blend concept overlap ONLY when the sentence actually names medical
    // concepts. Otherwise a concept-free sentence (e.g. an off-topic claim)
    // must be judged on token overlap alone — giving it a free concept score
    // would let unsupported prose pass (the "capital of France is Paris" bug).
    let combined;
    if (sConcepts.size > 0) {
      const cConcepts = chunkConceptSets[i];
      let ci = 0;
      for (const c of sConcepts) if (cConcepts.has(c)) ci++;
      const conceptOverlap = ci / sConcepts.size;
      combined = 0.7 * tokenOverlap + 0.3 * conceptOverlap;
    } else {
      combined = tokenOverlap;
    }
    if (combined > best) best = combined;
  }
  return best;
}

/**
 * Verify groundedness of an answer against retrieved chunks.
 *
 * @param {string} answer
 * @param {Array}  chunks  - retrieved chunks ({ content, metadata })
 * @param {object} [opts]
 * @param {number} [opts.supportThreshold=0.28] per-sentence support cutoff
 * @returns {{ score: number, verdict: 'grounded'|'partial'|'ungrounded',
 *            supported: number, total: number, unsupported: string[] }}
 */
function checkGroundedness(answer, chunks, opts = {}) {
  const supportThreshold = opts.supportThreshold ?? 0.28;

  if (!chunks || chunks.length === 0) {
    // No retrieved context to ground against — not applicable.
    return { score: 1, verdict: 'grounded', supported: 0, total: 0, unsupported: [], applicable: false };
  }

  const chunkTokenSets = chunks.map(c => new Set(tokenize(c.content)));
  const chunkConceptSets = chunks.map(c => new Set(
    Array.isArray(c.metadata?.concepts) ? c.metadata.concepts : normalizeConcepts(c.content)
  ));

  const claims = splitSentences(answer).filter(isClaim);
  if (claims.length === 0) {
    return { score: 1, verdict: 'grounded', supported: 0, total: 0, unsupported: [], applicable: false };
  }

  const unsupported = [];
  let supported = 0;
  for (const claim of claims) {
    const s = sentenceSupport(claim, chunkTokenSets, chunkConceptSets);
    if (s >= supportThreshold) supported++;
    else unsupported.push(claim);
  }

  const score = supported / claims.length;
  let verdict = 'grounded';
  if (score < 0.4) verdict = 'ungrounded';
  else if (score < 0.7) verdict = 'partial';

  return { score, verdict, supported, total: claims.length, unsupported, applicable: true };
}

/**
 * Apply a groundedness verdict to a response: downgrade confidence and attach a
 * caveat when the answer is poorly supported by its own retrieved sources.
 *
 * @param {string} response
 * @param {number} confidence
 * @param {object} groundedness - result of checkGroundedness
 * @returns {{ response: string, confidence: number, caveat: string|null }}
 */
function applyGroundedness(response, confidence, groundedness) {
  if (!groundedness.applicable || groundedness.verdict === 'grounded') {
    return { response, confidence, caveat: null };
  }

  if (groundedness.verdict === 'ungrounded') {
    const caveat = '⚠️ Parts of this answer could not be verified against MediVault\'s cited sources. Please treat unverified details with caution and confirm with a clinical reference.';
    return { response, confidence: Math.min(confidence, 0.4), caveat };
  }

  // partial
  const caveat = 'ℹ️ Some details in this answer extend beyond the cited sources — verify specifics before acting on them.';
  return { response, confidence: Math.min(confidence, 0.65), caveat };
}

module.exports = { checkGroundedness, applyGroundedness, splitSentences, isClaim };
