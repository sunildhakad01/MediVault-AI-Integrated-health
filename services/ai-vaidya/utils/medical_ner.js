// AI-Vaidya — medical_ner.js | MediVault Platform
// ==================================================
// Medical NLP enrichment layer (Roadmap A3, offline-lite).
//
// This is the "medical differentiator" stage from the RAG roadmap, implemented
// with curated clinical dictionaries instead of a heavyweight NER model
// (scispaCy/MedCAT) so it stays fully offline, dependency-free, and instant.
//
// Provides:
//   extractEntities(text)      → { drugs, conditions, labs, symptoms, procedures }
//   normalizeConcepts(text)    → canonical concept slugs (poor-man's UMLS CUI)
//   expandQuery(query)         → query enriched with clinical synonyms so a lay
//                                or Hindi/Hinglish phrasing retrieves the
//                                clinician-grade chunk ("heart attack" ⇒
//                                "myocardial infarction"). This is the single
//                                biggest recall win available without a model.
//   detectNegation(text, term) → true if `term` appears negated ("no history of
//                                diabetes"), so it is not treated as positive.
//
// Consumed by:
//   - ingest.js      → tags every chunk with its concepts (filtered retrieval)
//   - retriever.js   → query expansion before hybrid search
//   - context_builder → (future) filter patient records by query concepts

// ─── Concept lexicon ──────────────────────────────────────────────────────────
// Each concept has a canonical slug (the "CUI" analogue) and a list of surface
// forms: clinical terms, lay terms, common abbreviations, and Hindi/Hinglish.
// Retrieval expansion works by mapping ANY surface form → all the others.

const CONCEPTS = [
  // ── Conditions ──────────────────────────────────────────────────────────────
  { slug: 'myocardial_infarction', type: 'condition',
    terms: ['myocardial infarction', 'mi', 'heart attack', 'cardiac arrest', 'दिल का दौरा', 'dil ka daura', 'heart ka daura'] },
  { slug: 'hypertension', type: 'condition',
    terms: ['hypertension', 'high blood pressure', 'high bp', 'raised bp', 'htn', 'उच्च रक्तचाप', 'high bp', 'bp high'] },
  { slug: 'diabetes_mellitus', type: 'condition',
    terms: ['diabetes', 'diabetes mellitus', 't2dm', 'type 2 diabetes', 'type 1 diabetes', 'high sugar', 'blood sugar', 'sugar ki bimari', 'शुगर', 'madhumeh', 'मधुमेह'] },
  { slug: 'stroke', type: 'condition',
    terms: ['stroke', 'cerebrovascular accident', 'cva', 'brain attack', 'paralysis attack', 'लकवा', 'lakwa'] },
  { slug: 'asthma', type: 'condition',
    terms: ['asthma', 'reactive airway', 'wheezing', 'दमा', 'dama', 'saans ki bimari'] },
  { slug: 'copd', type: 'condition',
    terms: ['copd', 'chronic obstructive pulmonary disease', 'chronic bronchitis', 'emphysema'] },
  { slug: 'tuberculosis', type: 'condition',
    terms: ['tuberculosis', 'tb', 'koch', 'क्षय रोग', 'tb ki bimari'] },
  { slug: 'anaemia', type: 'condition',
    terms: ['anaemia', 'anemia', 'low haemoglobin', 'low hemoglobin', 'low hb', 'khoon ki kami', 'खून की कमी'] },
  { slug: 'hypothyroidism', type: 'condition',
    terms: ['hypothyroidism', 'underactive thyroid', 'low thyroid', 'thyroid ki bimari'] },
  { slug: 'hyperthyroidism', type: 'condition',
    terms: ['hyperthyroidism', 'overactive thyroid', 'high thyroid'] },
  { slug: 'depression', type: 'condition',
    terms: ['depression', 'major depressive disorder', 'mdd', 'low mood', 'udaasi', 'अवसाद'] },
  { slug: 'anxiety', type: 'condition',
    terms: ['anxiety', 'anxiety disorder', 'panic attack', 'ghabrahat', 'चिंता'] },
  { slug: 'dengue', type: 'condition',
    terms: ['dengue', 'break-bone fever', 'डेंगू'] },
  { slug: 'malaria', type: 'condition',
    terms: ['malaria', 'मलेरिया'] },
  { slug: 'dyslipidaemia', type: 'condition',
    terms: ['dyslipidaemia', 'dyslipidemia', 'high cholesterol', 'high lipids', 'high triglycerides'] },
  { slug: 'ckd', type: 'condition',
    terms: ['chronic kidney disease', 'ckd', 'renal impairment', 'renal failure', 'kidney failure', 'kidney disease', 'gurde ki bimari'] },

  // ── Symptoms ────────────────────────────────────────────────────────────────
  { slug: 'fever', type: 'symptom',
    terms: ['fever', 'pyrexia', 'high temperature', 'बुखार', 'bukhar'] },
  { slug: 'cough', type: 'symptom',
    terms: ['cough', 'productive cough', 'dry cough', 'खांसी', 'khansi'] },
  { slug: 'chest_pain', type: 'symptom',
    terms: ['chest pain', 'chest discomfort', 'angina', 'सीने में दर्द', 'seene mein dard', 'seena dard'] },
  { slug: 'breathlessness', type: 'symptom',
    terms: ['breathlessness', 'shortness of breath', 'dyspnoea', 'dyspnea', 'difficulty breathing', 'saans phoolna', 'साँस फूलना'] },
  { slug: 'headache', type: 'symptom',
    terms: ['headache', 'cephalalgia', 'सिरदर्द', 'sir dard'] },
  { slug: 'abdominal_pain', type: 'symptom',
    terms: ['abdominal pain', 'stomach ache', 'tummy pain', 'पेट दर्द', 'pet dard'] },

  // ── Labs / investigations ─────────────────────────────────────────────────────
  { slug: 'hba1c', type: 'lab',
    terms: ['hba1c', 'glycated haemoglobin', 'glycosylated hemoglobin', 'a1c', 'sugar test'] },
  { slug: 'fasting_glucose', type: 'lab',
    terms: ['fasting glucose', 'fasting plasma glucose', 'fpg', 'fasting sugar', 'fasting blood sugar', 'fbs'] },
  { slug: 'lipid_profile', type: 'lab',
    terms: ['lipid profile', 'cholesterol test', 'ldl', 'hdl', 'triglycerides', 'total cholesterol'] },
  { slug: 'cbc', type: 'lab',
    terms: ['cbc', 'complete blood count', 'haemogram', 'hemogram', 'blood count'] },
  { slug: 'lft', type: 'lab',
    terms: ['lft', 'liver function test', 'sgpt', 'sgot', 'alt', 'ast', 'bilirubin'] },
  { slug: 'kft', type: 'lab',
    terms: ['kft', 'rft', 'kidney function test', 'renal function test', 'creatinine', 'egfr', 'urea', 'bun'] },
  { slug: 'tsh', type: 'lab',
    terms: ['tsh', 'thyroid stimulating hormone', 'thyroid function test', 'tft', 'ft4', 'ft3'] },
  { slug: 'troponin', type: 'lab',
    terms: ['troponin', 'cardiac markers', 'ck-mb', 'trop-i'] },

  // ── Drugs / drug classes ──────────────────────────────────────────────────────
  { slug: 'metformin', type: 'drug',
    terms: ['metformin', 'glucophage'] },
  { slug: 'paracetamol', type: 'drug',
    terms: ['paracetamol', 'acetaminophen', 'crocin', 'dolo', 'tylenol'] },
  { slug: 'amlodipine', type: 'drug',
    terms: ['amlodipine', 'amlong', 'calcium channel blocker', 'ccb'] },
  { slug: 'ace_inhibitor', type: 'drug',
    terms: ['ace inhibitor', 'acei', 'ramipril', 'enalapril', 'lisinopril'] },
  { slug: 'arb', type: 'drug',
    terms: ['arb', 'angiotensin receptor blocker', 'telmisartan', 'losartan'] },
  { slug: 'statin', type: 'drug',
    terms: ['statin', 'atorvastatin', 'rosuvastatin', 'simvastatin'] },
  { slug: 'insulin', type: 'drug',
    terms: ['insulin', 'basal insulin', 'bolus insulin'] },
  { slug: 'amoxicillin', type: 'drug',
    terms: ['amoxicillin', 'amoxycillin', 'augmentin', 'amoxiclav'] },
  { slug: 'sglt2_inhibitor', type: 'drug',
    terms: ['sglt2 inhibitor', 'empagliflozin', 'dapagliflozin', 'canagliflozin'] },

  // ── Procedures / concepts ─────────────────────────────────────────────────────
  { slug: 'vaccination', type: 'procedure',
    terms: ['vaccination', 'immunization', 'immunisation', 'vaccine', 'tika', 'टीका'] },
  { slug: 'dialysis', type: 'procedure',
    terms: ['dialysis', 'haemodialysis', 'hemodialysis'] },
];

// Build fast lookup: surface form (lowercased) → concept
const TERM_INDEX = new Map();
for (const concept of CONCEPTS) {
  for (const term of concept.terms) {
    TERM_INDEX.set(term.toLowerCase(), concept);
  }
}

// Longest surface forms first, so "high blood pressure" matches before "bp".
const SORTED_TERMS = [...TERM_INDEX.keys()].sort((a, b) => b.length - a.length);

const NEGATION_CUES = [
  'no', 'not', 'without', 'denies', 'denied', 'negative for', 'absent', 'ruled out',
  'no history of', 'no h/o', 'never had', 'free of', 'nahi', 'नहीं',
];

// ─── Helpers ──────────────────────────────────────────────────────────────────

function normalizeText(text) {
  return (text || '').toLowerCase();
}

/**
 * Find every concept mentioned in `text` (by any surface form).
 * Returns an array of unique concept objects with the matched surface form.
 */
function matchConcepts(text) {
  const hay = normalizeText(text);
  const found = new Map(); // slug → { concept, surface }
  for (const term of SORTED_TERMS) {
    // Word-boundary-ish match; abbreviations like "mi"/"tb" need boundaries to
    // avoid matching inside words ("mi" in "family").
    const re = new RegExp(`(^|[^a-z0-9])${escapeRegex(term)}([^a-z0-9]|$)`, 'i');
    if (re.test(hay)) {
      const concept = TERM_INDEX.get(term);
      if (!found.has(concept.slug)) found.set(concept.slug, { concept, surface: term });
    }
  }
  return [...found.values()];
}

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Extract medical entities grouped by type.
 * @param {string} text
 * @returns {{ drugs: string[], conditions: string[], labs: string[], symptoms: string[], procedures: string[] }}
 */
function extractEntities(text) {
  const out = { drugs: [], conditions: [], labs: [], symptoms: [], procedures: [] };
  for (const { concept } of matchConcepts(text)) {
    const bucket = ({
      drug: 'drugs', condition: 'conditions', lab: 'labs',
      symptom: 'symptoms', procedure: 'procedures',
    })[concept.type];
    if (bucket && !out[bucket].includes(concept.slug)) out[bucket].push(concept.slug);
  }
  return out;
}

/**
 * Normalise text to a list of canonical concept slugs (UMLS-CUI analogue).
 * Stored on chunks so retrieval can filter/boost by exact concept overlap and
 * lay↔clinical↔Hindi phrasings all collapse to the same identifier.
 * @param {string} text
 * @returns {string[]} unique concept slugs
 */
function normalizeConcepts(text) {
  return matchConcepts(text).map(m => m.concept.slug);
}

/**
 * Expand a query with clinical synonyms of every concept it mentions.
 * Lay/Hindi phrasing gains the clinician-grade vocabulary that the corpus is
 * written in, dramatically improving cross-vocabulary recall.
 *
 * @param {string} query
 * @param {object} [opts]
 * @param {number} [opts.maxTermsPerConcept=4] cap synonyms to keep the query focused
 * @returns {{ expanded: string, concepts: string[], addedTerms: string[] }}
 */
function expandQuery(query, opts = {}) {
  const maxTerms = opts.maxTermsPerConcept ?? 4;
  const matches = matchConcepts(query);
  const addedTerms = [];
  const seen = new Set(normalizeText(query).split(/\W+/));

  for (const { concept, surface } of matches) {
    // Prefer the canonical (first) clinical term + a couple of alternates,
    // but skip the exact surface form already present and any Devanagari
    // (the corpus is English; Hindi surface forms only help the *match*, not
    // the expansion target).
    let count = 0;
    for (const term of concept.terms) {
      if (count >= maxTerms) break;
      const t = term.toLowerCase();
      if (t === surface) continue;
      if (/[^\x20-\x7E]/.test(term)) continue; // skip non-ASCII (Devanagari)
      // Only add multi-use clinical vocabulary, not the lay term back again
      if (seen.has(t)) continue;
      addedTerms.push(term);
      seen.add(t);
      count++;
    }
  }

  const expanded = addedTerms.length
    ? `${query} ${addedTerms.join(' ')}`
    : query;

  return {
    expanded,
    concepts: matches.map(m => m.concept.slug),
    addedTerms,
  };
}

/**
 * Detect whether a concept term is negated in the surrounding text.
 * NegEx-style: looks for a negation cue within ~5 tokens before the term.
 * @param {string} text
 * @param {string} term - surface form to check
 * @returns {boolean}
 */
function detectNegation(text, term) {
  const hay = normalizeText(text);
  const idx = hay.indexOf(normalizeText(term));
  if (idx === -1) return false;
  const window = hay.slice(Math.max(0, idx - 40), idx);
  return NEGATION_CUES.some(cue => window.includes(cue));
}

module.exports = {
  extractEntities,
  normalizeConcepts,
  expandQuery,
  detectNegation,
  CONCEPTS,
};
