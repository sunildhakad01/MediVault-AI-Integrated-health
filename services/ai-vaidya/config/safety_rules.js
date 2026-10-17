// AI-Vaidya — safety_rules.js | MediVault Platform
// ==================================================
// Structured medical safety constants used by the output guardrails (Roadmap
// A10). Kept declarative so a clinician can review/extend without touching logic.

// ─── Dosage safety bounds ──────────────────────────────────────────────────────
// Maximum adult daily doses for commonly-referenced drugs. If AI-Vaidya's output
// mentions a dose above these, the guardrail attaches a warning (it does not
// silently rewrite clinical text — flags for human verification).
// Sources: standard BNF / product-label adult maxima. Not a prescribing tool.

const DOSAGE_LIMITS = [
  { drug: 'paracetamol', aliases: ['acetaminophen', 'crocin', 'dolo', 'calpol'], maxDailyMg: 4000, unit: 'mg' },
  { drug: 'ibuprofen', aliases: ['brufen', 'combiflam'], maxDailyMg: 3200, unit: 'mg' },
  { drug: 'metformin', aliases: ['glucophage'], maxDailyMg: 2550, unit: 'mg' },
  { drug: 'amlodipine', aliases: [], maxDailyMg: 10, unit: 'mg' },
  { drug: 'atorvastatin', aliases: [], maxDailyMg: 80, unit: 'mg' },
  { drug: 'amoxicillin', aliases: ['amoxycillin'], maxDailyMg: 6000, unit: 'mg' },
  { drug: 'azithromycin', aliases: [], maxDailyMg: 1500, unit: 'mg' },
  { drug: 'aspirin', aliases: ['asa'], maxDailyMg: 4000, unit: 'mg' },
  { drug: 'tramadol', aliases: [], maxDailyMg: 400, unit: 'mg' },
  { drug: 'sertraline', aliases: [], maxDailyMg: 200, unit: 'mg' },
];

// ─── Crisis patterns (deterministic, non-LLM safety responses) ─────────────────
// Self-harm/suicide and obstetric/cardiac/stroke crises get a fixed, reviewed
// response with the right helpline — never left to model discretion (A10).

const CRISIS_TYPES = {
  self_harm: {
    patterns: [
      /\b(kill myself|end my life|suicid|self[-\s]?harm|want to die|don'?t want to (live|be alive)|harm myself|cut myself|overdose on purpose)\b/i,
      /\b(जान देना|आत्महत्या|खुद को नुकसान)\b/i,
      /\b(jaan dena chahta|marna chahta|khudkushi)\b/i,
    ],
    response: `I'm really sorry you're feeling this way — you deserve support right now, and you don't have to face this alone.

**Please reach out immediately:**
• **Tele‑MANAS (Govt. of India):** dial **14416** or **1‑800‑891‑4416** (24×7, many languages)
• **KIRAN mental health helpline:** **1800‑599‑0019** (24×7)
• If you are in immediate danger of harming yourself, **call 112 now** or go to the nearest emergency room.

If you can, tell someone you trust and stay with them. Talking to a trained counsellor or doctor can help — this feeling can ease with the right support.`,
  },
  cardiac: {
    patterns: [/\b(chest pain (and|with) (sweating|breathless)|crushing chest|heart attack)\b/i],
    // Cardiac / stroke emergencies are detected by core/red_flags.js; kept here for completeness.
    response: null,
  },
};

module.exports = { DOSAGE_LIMITS, CRISIS_TYPES };
