// AI-Vaidya — output_guardrails.js | MediVault Platform
// ========================================================
// Output-side clinical guardrails (Roadmap A10). Complements safety_filter.js
// (PII/diagnosis scrubbing) with:
//   • detectCrisis(query)        — deterministic self-harm/crisis response with
//                                  the correct mental-health helpline (never
//                                  left to LLM discretion).
//   • checkDosageSafety(text)    — flags any dose above the reviewed adult maxima
//                                  so a dangerous number is never delivered silently.
//   • applyOutputGuardrails(...) — runs the output checks and returns warnings.

const { DOSAGE_LIMITS, CRISIS_TYPES } = require('../config/safety_rules');

/**
 * Deterministic crisis detection. Returns a fixed, reviewed response object when
 * the query matches a crisis pattern (e.g. self-harm), else null. Run this
 * BEFORE the LLM so the safety response is never model-generated.
 * @param {string} query
 * @returns {{ type: string, response: string }|null}
 */
function detectCrisis(query) {
  if (!query) return null;
  for (const [type, def] of Object.entries(CRISIS_TYPES)) {
    if (!def.response) continue; // handled elsewhere (e.g. emergency flow)
    if (def.patterns.some(re => re.test(query))) {
      return { type, response: def.response };
    }
  }
  return null;
}

/**
 * Scan text for drug doses exceeding the safe adult daily maximum.
 * Matches patterns like "paracetamol 6000 mg", "6 g of paracetamol",
 * "metformin 3000mg/day". Conservative: only flags clear dose mentions.
 * @param {string} text
 * @returns {Array<{ drug: string, foundMg: number, maxMg: number }>}
 */
function checkDosageSafety(text) {
  if (!text) return [];
  const lower = text.toLowerCase();
  const warnings = [];

  for (const limit of DOSAGE_LIMITS) {
    const names = [limit.drug, ...limit.aliases].map(escapeRegex).join('|');
    // Dose can appear before or after the drug name; capture number + unit.
    const re = new RegExp(
      `(?:(\\d+(?:\\.\\d+)?)\\s*(mg|g|gram|grams)[^.;\\n]{0,30}?(?:${names})|(?:${names})[^.;\\n]{0,30}?(\\d+(?:\\.\\d+)?)\\s*(mg|g|gram|grams))`,
      'gi'
    );
    let m;
    let worst = 0;
    while ((m = re.exec(lower)) !== null) {
      const num = parseFloat(m[1] || m[3]);
      const unit = (m[2] || m[4] || 'mg').toLowerCase();
      if (isNaN(num)) continue;
      const mg = unit.startsWith('g') ? num * 1000 : num;
      // Heuristic: treat as a per-dose or daily figure; flag if it exceeds the
      // daily maximum (a single dose above the DAILY max is unambiguously unsafe).
      if (mg > limit.maxDailyMg && mg > worst) worst = mg;
    }
    if (worst > 0) {
      warnings.push({ drug: limit.drug, foundMg: worst, maxMg: limit.maxDailyMg });
    }
  }
  return warnings;
}

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Apply output guardrails to a generated response.
 * @param {string} response
 * @returns {{ response: string, warnings: string[], dosageFlags: Array }}
 */
function applyOutputGuardrails(response) {
  const warnings = [];
  let out = response || '';

  const dosageFlags = checkDosageSafety(out);
  if (dosageFlags.length) {
    const list = dosageFlags
      .map(f => `${f.drug} (${f.foundMg} mg vs max ${f.maxMg} mg/day)`)
      .join('; ')
      ;
    warnings.push(`dosage_over_max:${dosageFlags.map(f => f.drug).join(',')}`);
    out += `\n\n⚠️ **Dosage safety check:** a dose above the usual adult maximum was mentioned — ${list}. Do not exceed recommended limits; verify against a clinical reference and confirm with a prescriber.`;
  }

  return { response: out, warnings, dosageFlags };
}

module.exports = { detectCrisis, checkDosageSafety, applyOutputGuardrails };
