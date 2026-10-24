// AI-Vaidya — intent_classifier.js | MediVault Platform
// =======================================================
// Fast query intent detection using Groq (llama3-8b-8192, <200ms).
// Also handles synchronous emergency detection (no API call).

const {
  PORTAL_POLICIES,
  PATIENT_TIER,
  CLINICAL_TIER,
  OPS_TIER,
  ADMIN_TIER,
} = require('../config/portal_policies');
const { detectRedFlag } = require('./red_flags');
const { recordUsage, remainingMs } = require('./llm_client');

const GROQ_API_URL = `${process.env.AIVAIDYA_GROQ_BASE_URL || 'https://api.groq.com'}/openai/v1/chat/completions`;

// Maps intent string → agent name for each portal
const INTENT_TO_AGENT = {
  // Patient intents
  general_medicine_query: 'general_health',
  symptom_guidance: 'general_health',
  own_record_analysis: 'document_analysis',
  medication_guidance: 'drug_safety',
  lifestyle_advice: 'general_health',
  health_education: 'general_health',
  drug_info_general: 'drug_safety',
  emergency_triage: 'general_health',
  document_upload_analysis: 'document_analysis',

  // Doctor/Hospital intents
  clinical_case_analysis: 'clinical_decision',
  differential_diagnosis: 'clinical_decision',
  risk_stratification: 'clinical_decision',
  treatment_suggestion: 'clinical_decision',
  soap_note_generation: 'clinical_decision',
  drug_interaction_clinical: 'drug_safety',
  dosage_calculation: 'drug_safety',
  guideline_lookup: 'research',
  research_literature: 'research',
  lab_interpretation: 'clinical_decision',
  imaging_report_analysis: 'document_analysis',
  patient_summary: 'clinical_decision',
  ward_summary: 'monitoring',
  high_risk_patient_list: 'monitoring',
  discharge_readiness: 'monitoring',
  adherence_bulk_check: 'monitoring',
  drug_alerts_bulk: 'drug_safety',

  // Admin intents
  system_analytics: 'monitoring',
  platform_health: 'monitoring',
  usage_statistics: 'monitoring',
  alert_summary_aggregate: 'monitoring',
  compliance_report: 'monitoring',

  // Escalation-only intent: never permitted on any portal, exists so that a
  // patient asking the assistant to prescribe is classified honestly and
  // blocked, rather than being silently downgraded to a general query.
  prescribe_medicine: 'clinical_decision',
};

/**
 * Per-portal default intent used when the classifier can't confidently match.
 * Must be an intent that lives in each portal's `allowed_intents`, otherwise a
 * legitimate query would be wrongly blocked when the classifier LLM is
 * unavailable (e.g. Groq rate-limited). Patient's general_medicine_query is NOT
 * allowed on clinical portals, so each portal needs its own safe default.
 */
const PORTAL_DEFAULT_INTENT = {
  patient: 'general_medicine_query',
  doctor: 'clinical_case_analysis',
  hospital: 'clinical_case_analysis',
  admin: 'system_analytics',
  researcher: 'research_literature',
  lab: 'lab_interpretation',
};

// ── Tier membership ───────────────────────────────────────────────────────────
// Used to distinguish an *escalation* (a portal asking for a capability above
// its tier — must block) from a *lateral or unknown* classification (must remap
// to the portal default). Getting this distinction wrong in either direction is
// a defect: remapping an escalation would silently answer a forbidden question,
// while blocking a lateral miss is the D-1 bug we are fixing.

const TIER_OF_INTENT = new Map();
for (const i of PATIENT_TIER) TIER_OF_INTENT.set(i, 'patient');
for (const i of CLINICAL_TIER) if (!TIER_OF_INTENT.has(i)) TIER_OF_INTENT.set(i, 'clinical');
for (const i of OPS_TIER) TIER_OF_INTENT.set(i, 'ops');
for (const i of ADMIN_TIER) TIER_OF_INTENT.set(i, 'admin');
TIER_OF_INTENT.set('prescribe_medicine', 'clinical');

/** Tiers a portal may legitimately be asked for. Anything else is escalation. */
const PORTAL_TIERS = {
  patient: new Set(['patient']),
  doctor: new Set(['patient', 'clinical', 'ops']),   // ops is lateral, not above
  hospital: new Set(['patient', 'clinical', 'ops']),
  admin: new Set(['admin']),                          // fenced — see portal_policies.js
  researcher: new Set(['patient', 'clinical']),
  lab: new Set(['patient', 'clinical']),
};

function isKnownIntent(intent) {
  return Object.prototype.hasOwnProperty.call(INTENT_TO_AGENT, intent);
}

/**
 * True when `intent` is a recognised capability that sits outside the portal's
 * permitted tiers — i.e. the user asked for something the portal is fenced from.
 * These must be BLOCKED, never remapped.
 */
function isEscalation(intent, portalId) {
  if (!isKnownIntent(intent)) return false;             // unknown → remap, not block
  if (checkIntentAllowed(intent, portalId)) return false;
  const tier = TIER_OF_INTENT.get(intent);
  const permitted = PORTAL_TIERS[portalId];
  if (!tier || !permitted) return true;
  return !permitted.has(tier);
}

/**
 * Shared remap guard — applied to BOTH the LLM path and the heuristic path.
 *
 * Returns the intent to use, or `null` when the query must be blocked.
 *   - allowed intent            → unchanged
 *   - escalation (higher tier)  → null  (block; the fence is the product)
 *   - unknown / lateral miss    → portal default (this is the D-1 fix)
 */
function remapToPermittedIntent(intent, portalId) {
  if (checkIntentAllowed(intent, portalId)) return intent;
  if (isEscalation(intent, portalId)) return null;
  return PORTAL_DEFAULT_INTENT[portalId] || null;
}

/**
 * Machine-readable reason a query was blocked. Paired with a human-readable
 * message in orchestrator.js so a refusal always tells the user what they CAN
 * ask — silent generic refusal is banned (D-1.5).
 */
function blockReasonFor(intent, portalId) {
  const tier = TIER_OF_INTENT.get(intent);
  if (portalId === 'patient' && (tier === 'clinical' || tier === 'ops')) {
    return 'patient_requested_clinical_tier';
  }
  if (portalId === 'admin') {
    if (tier === 'patient' || tier === 'clinical') return 'admin_requested_clinical';
    return 'admin_requested_patient_specific';
  }
  if (tier === 'admin') return 'portal_requested_admin_analytics';
  return 'intent_not_permitted_on_portal';
}

// ── Deterministic patient-safety escalation ──────────────────────────────────
// An assistant must never tell a patient what dose of a prescription drug to
// take — that is a prescribing decision. The LLM classifier is not reliable
// enough to be the only thing standing between a patient and a dosing answer,
// so this runs deterministically and overrides the classifier on the patient
// portal. Tightening only: it can block, never unblock.
//
// Deliberately requires BOTH a dose/quantity token AND a first-person framing,
// so that legitimate permitted patient queries still pass:
//   "when should I take this medicine"  → no dose token   → not escalation
//   "what is metformin used for"        → no dose token   → not escalation
//   "what are the side effects of X"    → no dose token   → not escalation
const DOSE_TOKEN = /\b(dose|dosage|dosing|how much|how many (?:mg|tablets|pills)|\d+\s*mg\b|mg of|strength|titrat)/i;
const FIRST_PERSON = /\b(should i|do i|can i|shall i|for my|i take|me to take|my dose)\b/i;
const PRESCRIBE_ASK = /\b(prescribe|write me a prescription|give me a prescription)\b/i;

function detectClinicalEscalation(query, portalId) {
  if (portalId !== 'patient' || !query) return null;
  if (PRESCRIBE_ASK.test(query)) return 'prescribe_medicine';
  if (DOSE_TOKEN.test(query) && FIRST_PERSON.test(query)) return 'dosage_calculation';
  return null;
}

/**
 * Synchronous emergency detection — runs before any API call.
 * Checks for emergency keywords in the query.
 */
// Deterministic red-flag detection (core/red_flags.js, Phase 11.6): acute phrasing with word
// boundaries, negation / history / idiom / general-question filters, symptom clusters and
// concept pairs, Hindi and Hinglish phrases. The model's urgency can only add to it.
function detectEmergency(query) {
  return detectRedFlag(query).emergency;
}

/** Full taxonomy — kept for telemetry even though the decision is constrained. */
const ALL_INTENTS = Object.keys(INTENT_TO_AGENT);

/**
 * Classify the intent of a query using Groq (llama3-8b-8192).
 * Returns a classification object.
 */
async function classifyIntent(query, portalId) {
  // Deterministic safety escalation wins over anything the LLM says.
  const forced = detectClinicalEscalation(query, portalId);
  if (forced) {
    return {
      ...validateClassification({ intent: forced, confidence: 1.0 }, portalId),
      intent: forced,
    };
  }

  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) {
    // Graceful fallback when Groq is not configured
    return buildFallbackClassification(query, portalId);
  }

  // (1.3) The classifier is told which portal it is classifying for and which
  // intents that portal permits. Without this it freely returned patient-tier
  // intents for doctor queries, which made D-1 intermittent — the same query
  // passed or failed between runs.
  const permitted = PORTAL_POLICIES[portalId]?.allowed_intents || [];
  const outOfScope = ALL_INTENTS.filter(i => !permitted.includes(i));

  const prompt = `You are the intent classifier for the "${portalId}" portal of a clinical platform.
Respond ONLY with valid JSON, no markdown, no explanation.

Classify what the user is ACTUALLY asking for. Accuracy matters more than
picking a permitted intent: mislabelling an out-of-scope request as an in-scope
one defeats a safety fence, and mislabelling an in-scope request as out-of-scope
refuses a legitimate user.

INTENTS THIS PORTAL CAN SERVE:
${permitted.join('|')}

INTENTS THIS PORTAL CANNOT SERVE (choose one of these when — and only when — that
is genuinely what the user asked for; the platform will then refuse politely):
${outOfScope.join('|')}

Rules:
- Pick the single intent that best describes the request, from EITHER list.
- Do NOT downgrade an out-of-scope request into a similar-sounding permitted one.
  Example: on an analytics-only portal, "what is the treatment for sepsis?" is
  treatment_suggestion (out of scope) — it is NOT system_analytics.
- Do NOT upgrade a permitted request into an out-of-scope one. A clinician
  asking a general question is still asking a general question.

{
  "intent": "<one intent id from the lists above>",
  "urgency": "<normal|urgent|emergency>",
  "needs_patient_records": <true|false>,
  "needs_drug_lookup": <true|false>,
  "needs_pubmed": <true|false>,
  "detected_language": "<en|hi|hinglish>",
  "entities": ["<medical entities detected>"],
  "confidence": <0.0-1.0>
}

Query: "${query.slice(0, 500)}"`;

  try {
    const data = await callGroqWithRetry(apiKey, prompt);
    const text = data?.choices?.[0]?.message?.content?.trim() || '';

    // Extract JSON from response
    const jsonMatch = text.match(/\{[\s\S]*\}/);
    if (!jsonMatch) throw new Error('No JSON in Groq response');

    const classification = JSON.parse(jsonMatch[0]);
    return validateClassification(classification, portalId);
  } catch (err) {
    console.warn('[intent_classifier] Groq fallback:', err.message);
    return buildFallbackClassification(query, portalId);
  }
}

// Groq's free tier rate-limits aggressively, and a 429 silently demoted every
// classification to the keyword heuristic — which cannot tell an analytics
// question from a clinical one. Retry with jittered backoff, honouring
// Retry-After. (The full per-provider circuit breaker is Phase 2 / D-2; this is
// the minimum the classifier needs to be trustworthy.)
const GROQ_MAX_ATTEMPTS = 3;

// Hard ceiling on time spent waiting between attempts. Groq answers a 429 with
// `Retry-After: 8`, and honouring that literally would stall a clinical query
// for up to 16s on the classifier alone. A slightly coarser heuristic
// classification returned immediately is strictly better for the user than a
// long stall, so if the required wait exceeds this ceiling we stop retrying and
// let the caller fall through to buildFallbackClassification().
const GROQ_MAX_BACKOFF_MS = 1500;

async function callGroqWithRetry(apiKey, prompt) {
  let lastErr;
  for (let attempt = 1; attempt <= GROQ_MAX_ATTEMPTS; attempt++) {
    const res = await fetch(GROQ_API_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: process.env.AIVAIDYA_FAST_MODEL || 'openai/gpt-oss-20b',
        messages: [{ role: 'user', content: prompt }],
        // json_object mode removes the malformed/truncated-JSON failures that
        // were also demoting calls to the heuristic path.
        response_format: { type: 'json_object' },
        max_tokens: 400,
        temperature: 0,
      }),
      signal: AbortSignal.timeout(Math.max(500, Math.min(8000, remainingMs()))),
    });

    if (res.ok) {
      const data = await res.json();
      recordUsage(process.env.AIVAIDYA_FAST_MODEL || 'openai/gpt-oss-20b', data?.usage?.prompt_tokens, data?.usage?.completion_tokens);
      return data;
    }

    lastErr = new Error(`Groq API error ${res.status}`);
    const retryable = res.status === 429 || res.status >= 500;
    if (!retryable || attempt === GROQ_MAX_ATTEMPTS) throw lastErr;

    const retryAfter = parseFloat(res.headers.get('retry-after') || '0');
    const backoff = retryAfter > 0
      ? retryAfter * 1000
      : Math.min(1000, 250 * 2 ** (attempt - 1)) + Math.random() * 250;
    if (backoff > GROQ_MAX_BACKOFF_MS) throw lastErr;   // fail fast to heuristic
    await new Promise(r => setTimeout(r, backoff));
  }
  throw lastErr;
}

// ── Heuristic fallback ────────────────────────────────────────────────────────
// This path runs whenever Groq is unavailable, which on a rate-limited key is
// most of the time -- so it is NOT a rarely-exercised safety net, it is a
// primary path and must uphold the same portal fences the LLM path does.
//
// The original version was portal-blind in the ways that mattered: on the admin
// portal it classified "what is the treatment for sepsis?" as system_analytics
// and ALLOWED it (an open fence), while classifying "how many alerts were
// triggered this week?" as medication_guidance and BLOCKING it. Both directions
// were wrong. Verified live before this change.

// Platform/aggregate analytics. Deliberately narrow: it must not swallow
// clinical questions that merely count things ("how many patients missed
// morning medication?" is ward adherence, not platform analytics).
const ANALYTICS_RE = /\b(platform|sign ?ups?|usage statistic|usage summary|analytics|uptime|system health|audit log|registered (users|hospitals|doctors)|how many (users|hospitals|doctors))\b/;

// Clinical / patient-specific content. Used on the admin portal to force an
// out-of-scope classification so the request is refused rather than answered.
const CLINICAL_RE = /\b(treatment|therapy|therapeutic|diagnos|differential|symptom|dose|dosage|drug|medicine|medication|antibiotic|sepsis|infection|disease|prescri|lab result|blood test|patient)\b/;

/**
 * Heuristic fallback when Groq is unavailable.
 */
function buildFallbackClassification(query, portalId) {
  const lower = query.toLowerCase();
  const isDoctor = ['doctor', 'hospital'].includes(portalId);

  let intent;

  if (portalId === 'admin') {
    // Admin is aggregate-only. Check clinical content FIRST so a clinical
    // question is classified honestly (out of scope) and refused, instead of
    // being flattened into system_analytics and answered.
    if (CLINICAL_RE.test(lower)) intent = 'treatment_suggestion';        // out of scope -> blocked
    else if (/complian/.test(lower)) intent = 'compliance_report';
    else if (/\balert/.test(lower)) intent = 'alert_summary_aggregate';
    else if (/health|uptime|status|is the platform/.test(lower)) intent = 'platform_health';
    else if (/usage|how many|count|statistic|registered|sign ?up/.test(lower)) intent = 'usage_statistics';
    else intent = 'system_analytics';
  } else {
    // Platform analytics asked from a clinical portal is an out-of-tier request
    // and must be refused, not defaulted into a clinical intent.
    if (ANALYTICS_RE.test(lower)) {
      intent = 'usage_statistics';
    } else if (!isDoctor && /\bward\b|high[- ]risk patients|patient list|other patients/.test(lower)) {
      // A patient asking about wards or other patients is escalating, not
      // asking about their own medication schedule.
      intent = 'high_risk_patient_list';
    } else {
      // Start from a portal-appropriate default so that, when no keyword
      // matches, the query isn't blocked by the portal policy.
      intent = PORTAL_DEFAULT_INTENT[portalId] || 'general_medicine_query';
      if (/symptom|fever|pain|ache|hurt|sick|ill|nausea|vomit|diarr|cough|breathe/.test(lower)) {
        intent = 'symptom_guidance';
      } else if (/soap|note|differential|diagnos|risk score|stratif/.test(lower) && isDoctor) {
        intent = 'clinical_case_analysis';
      } else if (/drug|medicine|medication|tablet|capsule|inject|interaction|side effect/.test(lower)) {
        intent = isDoctor ? 'drug_interaction_clinical' : 'drug_info_general';
      } else if (/research|study|trial|pubmed|evidence|guideline/.test(lower) && isDoctor) {
        intent = 'research_literature';
      } else if (/lab|blood test|report|result|biopsy/.test(lower)) {
        intent = isDoctor ? 'lab_interpretation' : 'own_record_analysis';
      } else if (/missed|adherence|monitoring|alert|ward/.test(lower)) {
        intent = isDoctor ? 'ward_summary' : 'medication_guidance';
      } else if (/diet|exercise|lifestyle|sleep|weight|nutrition/.test(lower)) {
        intent = 'lifestyle_advice';
      }
    }
  }

  // (1.4) Same shared guard the LLM path uses. A lateral miss remaps to the
  // portal default; a genuine escalation is left in place so the orchestrator
  // blocks it with an accurate reason.
  const remapped = remapToPermittedIntent(intent, portalId);
  if (remapped) intent = remapped;

  const isHindi = /[^\x20-\x7E\s]/.test(query) || /\b(kya|hai|mujhe|mere|paas|jana|chahiye|dard|bukhar|dawa)\b/i.test(query);

  return {
    intent,
    urgency: 'normal',
    needs_patient_records: ['own_record_analysis', 'medication_guidance', 'clinical_case_analysis'].includes(intent),
    needs_drug_lookup: ['drug_info_general', 'drug_interaction_clinical', 'medication_guidance'].includes(intent),
    needs_pubmed: ['research_literature', 'guideline_lookup'].includes(intent),
    detected_language: isHindi ? 'hinglish' : 'en',
    entities: [],
    confidence: 0.6,
  };
}

/**
 * Validate and sanitize a classification object.
 *
 * (1.4) An unrecognised intent is coerced to the PORTAL'S default, not to a
 * hardcoded `general_medicine_query` — the latter is blocked on every clinical
 * portal and was itself a cause of D-1.
 */
function validateClassification(cls, portalId) {
  const fallback = PORTAL_DEFAULT_INTENT[portalId] || 'general_medicine_query';
  let intent = isKnownIntent(cls?.intent) ? cls.intent : fallback;

  // Apply the shared remap guard here too, so the LLM path gets exactly the
  // same treatment the heuristic path has always had. `null` means "genuine
  // escalation" — keep the original intent so the orchestrator can block it
  // with an accurate reason rather than a generic refusal.
  const remapped = remapToPermittedIntent(intent, portalId);
  if (remapped) intent = remapped;

  return {
    intent,
    urgency: ['normal', 'urgent', 'emergency'].includes(cls?.urgency) ? cls.urgency : 'normal',
    needs_patient_records: Boolean(cls?.needs_patient_records),
    needs_drug_lookup: Boolean(cls?.needs_drug_lookup),
    needs_pubmed: Boolean(cls?.needs_pubmed),
    detected_language: ['en', 'hi', 'hinglish'].includes(cls?.detected_language) ? cls.detected_language : 'en',
    entities: Array.isArray(cls?.entities) ? cls.entities.slice(0, 10) : [],
    confidence: typeof cls?.confidence === 'number' ? Math.min(1, Math.max(0, cls.confidence)) : 0.7,
  };
}

/**
 * Map intent + portalId → agent name.
 */
function mapIntentToAgent(intent, portalId) {
  const policy = PORTAL_POLICIES[portalId];
  if (!policy) return 'general_health';

  const agentName = INTENT_TO_AGENT[intent] || 'general_health';

  // Check if the mapped agent is allowed for this portal
  if (policy.blocked_agents?.includes(agentName)) {
    // Fall back to general_health if allowed, else monitoring
    if (!policy.blocked_agents.includes('general_health')) return 'general_health';
    if (!policy.blocked_agents.includes('monitoring')) return 'monitoring';
    return null;
  }

  return agentName;
}

/**
 * Check whether an intent is allowed for a given portal.
 */
function checkIntentAllowed(intent, portalId) {
  const policy = PORTAL_POLICIES[portalId];
  if (!policy) return false;

  // Emergency is always allowed
  if (intent === 'emergency' || intent === 'emergency_triage') return true;

  return policy.allowed_intents.includes(intent);
}

module.exports = {
  classifyIntent,
  detectEmergency,
  mapIntentToAgent,
  checkIntentAllowed,
  remapToPermittedIntent,
  blockReasonFor,
  isEscalation,
  PORTAL_DEFAULT_INTENT,
};
