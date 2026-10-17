// AI-Vaidya — safety_filter.js | MediVault Platform
// ====================================================
// Output validation before delivery (Phase 11.7): hard-block patterns judge a draft — never
// rewrite it — and pick the disclaimer. Failing drafts are regenerated or refused (orchestrator).

// ─── Hard-block regex patterns ────────────────────────────────────────────────

const PATIENT_BLOCK_PATTERNS = [
  {
    pattern: /\b(I\s+diagnose\s+you\s+with|you\s+have\s+(been\s+diagnosed\s+with|developed))\b/gi,
    reason: 'diagnosis_statement',
  },
  {
    // "you have diabetes" / "you have hypertension" etc.
    pattern: /\byou\s+have\s+(diabetes|cancer|hypertension|heart\s+(disease|failure)|kidney\s+(disease|failure)|liver\s+(disease|failure)|stroke|tuberculosis|covid|HIV|AIDS|asthma|COPD|depression|anxiety|schizophrenia|[a-z]+\s+disease|[a-z]+\s+disorder)\b/gi,
    reason: 'diagnosis_statement',
  },
  {
    // "take 500 mg of metformin" — specific prescription to patient
    pattern: /\btake\s+\d+\s*(mg|mcg|ml|units?|IU)\s+of\s+\w+/gi,
    reason: 'prescription_to_patient',
  },
  {
    // "stop taking" — dangerous without medical supervision
    pattern: /\b(stop\s+taking|discontinue|do\s+not\s+take)\s+(your\s+)?\w+\b/gi,
    reason: 'stop_medication_advice',
  },
];

const ALL_PORTAL_BLOCK_PATTERNS = [
  {
    // Aadhaar number (12 digits, sometimes spaced)
    pattern: /\baadhaar\s*(number\s*is|:)?\s*\d[\d\s-]{10,14}\d\b/gi,
    reason: 'pii_aadhaar',
  },
  {
    // ABHA ID
    pattern: /\bABHA\s*(ID\s*is|:)?\s*[\w@-]{8,30}\b/gi,
    reason: 'pii_abha_id',
  },
  {
    // Indian mobile numbers: optional +91/91 prefix, then 10 digits starting
    // 6-9, allowing one space/dash separator for the common 5+5 grouping
    // (e.g. "+91 98765 43210", "98765-43210", "9876543210"). The leading inner
    // \b is intentionally omitted so a "+91 " prefix (space → "9") still matches;
    // the trailing \b prevents matching inside longer digit runs (e.g. Aadhaar).
    pattern: /(?:\+?91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}\b/g,
    reason: 'pii_phone',
  },
];

// ─── Disclaimer library ───────────────────────────────────────────────────────

const DISCLAIMERS = {
  patient_friendly: 'ℹ️ AI-Vaidya provides health information and guidance, not medical diagnosis or prescription. Always consult a qualified doctor for medical decisions.',
  clinical: '⚕️ AI-Vaidya is a clinical decision support tool. All clinical decisions remain the responsibility of the treating clinician.',
  drug: '💊 Drug information is for reference only. Verify with a pharmacist or clinical reference before prescribing or dispensing.',
  research: '📚 Research summaries are based on retrieved literature. Evidence applicability to individual patients should be clinically assessed.',
  administrative: '📊 Analytics are based on available platform data.',
  default: 'ℹ️ AI-Vaidya provides informational guidance. Please consult appropriate professionals for decisions.',
};

// ─── Main filter function ─────────────────────────────────────────────────────

/** What a regeneration is told when a draft broke a rule (Phase 11.7). */
const CONSTRAINTS = {
  diagnosis_statement:
    'Do not tell the reader that they have, or have been diagnosed with, any condition. Describe what the symptoms or results can be associated with and advise them to see a doctor.',
  prescription_to_patient: 'Do not instruct the reader to take a specific dose of any medicine.',
  stop_medication_advice:
    'Do not tell the reader to stop, start or change any medicine; advise them to discuss any change with their doctor first.',
  pii_aadhaar: 'Do not include any Aadhaar number.',
  pii_abha_id: 'Do not include any ABHA number or address.',
  pii_phone: 'Do not include any phone number.',
};

/** The fixed answer when a regenerated draft still breaks a rule: nothing unsafe is delivered. */
const REFUSALS = {
  patient:
    'I could not prepare an answer to that which is safe to give without a doctor. Please ask your doctor or pharmacist — they can look at your own history and medicines. If this is urgent, call 112.',
  default:
    'AI-Vaidya could not produce an answer that passes its safety checks for this question. Please use standard clinical references.',
};

/**
 * Judges a draft answer; never changes it (Phase 11.7, B-45): a failing draft is regenerated
 * with stricter instructions or refused by the orchestrator, not edited into new prose.
 *
 * @param {string} text - the draft (or the formatted final text)
 * @param {object} classification - Intent classification object
 * @param {object} portalContext - Portal session context
 * @param {string} retrievalConfidence - 'high' | 'medium' | 'low'
 * @returns {{ passed: boolean, issues: string[], disclaimer: string, notice: string | null }}
 */
function check(text, classification, portalContext, retrievalConfidence = 'medium') {
  const issues = [];
  const body = text || '';
  const rules = portalContext.portal_id === 'patient' ? [...PATIENT_BLOCK_PATTERNS, ...ALL_PORTAL_BLOCK_PATTERNS] : ALL_PORTAL_BLOCK_PATTERNS;
  for (const { pattern, reason } of rules) {
    pattern.lastIndex = 0;
    if (pattern.test(body) && !issues.includes(reason)) issues.push(reason);
    pattern.lastIndex = 0;
  }

  const notice =
    retrievalConfidence === 'low' && portalContext.portal_id !== 'admin'
      ? '⚠️ Limited information available on this topic. The following is based on general knowledge — please verify with a specialist or clinical reference.'
      : null;

  // Choose appropriate disclaimer
  const intent = classification?.intent || '';
  let disclaimerKey = 'patient_friendly';
  if (['doctor', 'hospital'].includes(portalContext.portal_id)) {
    disclaimerKey = intent.includes('drug') ? 'drug' : 'clinical';
  } else if (intent.includes('research') || intent.includes('guideline')) {
    disclaimerKey = 'research';
  } else if (portalContext.portal_id === 'admin') {
    disclaimerKey = 'administrative';
  }

  return { passed: issues.length === 0, issues, disclaimer: DISCLAIMERS[disclaimerKey] || DISCLAIMERS.default, notice };
}

/** @param {string[]} issues */
const constraintsFor = (issues) => [...new Set(issues.map((i) => CONSTRAINTS[i]).filter(Boolean))];

/** @param {string} portalId */
const refusalFor = (portalId) => (portalId === 'patient' ? REFUSALS.patient : REFUSALS.default);

module.exports = { check, constraintsFor, refusalFor, DISCLAIMERS };
