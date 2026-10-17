// @ts-check
/* eslint-disable security/detect-unsafe-regex -- every repetition is bounded ({0,n}) or a plain
   word list, and the input is at most 2,000 characters; tests/unit/redflags.test.ts times
   pathological inputs (ReDoS guard). */
// AI-Vaidya — red_flags.js | MediVault Platform
// ==============================================
// Deterministic emergency detection (brief Phase 11.6, B-44, F-AI-4). Runs before any model:
// a match returns the fixed emergency response (call 112). The intent model may still raise a
// question to "emergency" afterwards, but nothing can lower a deterministic match.
//
// How it decides, in order:
//   1. Acute phrasing rules (word boundaries) — the symptom is happening, not discussed.
//   2. Each match is dropped when the words just before it negate it ("no chest pain"),
//      place it in the past ("had a stroke last year", "history of"), or make it an idiom
//      ("stroke of luck", "heat stroke" for the stroke rule).
//   3. A general-knowledge question ("what is a stroke?", "how to prevent a heart attack")
//      without any sign that someone is affected now is not an emergency.
//   4. Symptom clusters: two findings that are urgent together even when each alone is not.
//   5. Hindi (Devanagari) and Hinglish phrases.
//
// STATUS: every rule and phrase here is pending clinical review (needsClinicalReview) —
// assembled from widely published emergency warning signs, not yet signed off by a clinician.
// The labelled evaluation set is tests/redflags.jsonl (`npm run ai:redflags`).

/** @typedef {{ id: string, re: RegExp, stroke?: boolean }} Rule */

/** @type {Rule[]} */
const RULES = [
  { id: 'chest_pain', re: /\b(chest|heart)\s+(pain|pressure|tightness|heaviness)\b|\bcrushing\s+(chest|pain)\b|\b(pain|pressure|tightness|heaviness)\s+in\s+(my|his|her|the)\s+chest\b|\bclutching\s+(my|his|her|their|the)\s+chest\b/i },
  {
    id: 'breathing',
    re: /\b(can'?t|cannot|can\s+not|unable\s+to|struggling\s+to|hard\s+to)\s+breathe?\b|\b(difficulty|trouble)\s+breathing\b|\b(not|stopped)\s+breathing\b|\bgasping\s+for\s+(air|breath)\b|\bchoking\b|\b(lips?|face|skin)\s+(is\s+|are\s+|has\s+|have\s+)?(turning\s+|turned\s+|gone\s+|going\s+)?blue\b/i,
  },
  {
    id: 'unconscious',
    re: /\b(unconscious|unresponsive|passed\s+out|collapsed|won'?t\s+wake\s+up|not\s+waking\s+up|can'?t\s+wake\s+(him|her|them|up)|not\s+respond(ing)?(\s+to\s+\w+)?)\b/i,
  },
  {
    id: 'stroke_signs',
    re: /\b(face\s+(is\s+)?droop\w*|drooping\s+(face|mouth)|slurred\s+speech|slurring\s+(his|her|my)?\s*words|arm\s+(is\s+)?(suddenly\s+)?weak|one\s+side\s+of\s+(the\s+|my\s+|his\s+|her\s+)?(body|face)\s+(is\s+|went\s+|has\s+gone\s+)?(weak|numb|paraly\w+)|sudden(ly)?\s+(can'?t|cannot|unable\s+to)\s+(speak|talk|move)|speech\s+(is|became|has\s+become|got|sounds?|went)\s+slurred|(can'?t|cannot|unable\s+to)\s+(lift|raise|move)\s+(his|her|my|their)\s+(left\s+|right\s+)?(arm|leg|hand)|smile\s+(is|looks|has\s+gone)\s+(uneven|crooked|lopsided|droopy))\b/i,
  },
  {
    id: 'stroke',
    stroke: true,
    re: /\b(having|had|has\s+had|is\s+having|might\s+be\s+having|think\s+(i'?m|i\s+am|he'?s|she'?s|he\s+is|she\s+is|they'?re)\s+having)\s+a\s+(stroke|heart\s+attack)\b|\bheart\s+attack\s+(right\s+now|now)\b/i,
  },
  {
    id: 'bleeding',
    re: /\b(severe|heavy|heavily|uncontrolled|profuse)\s+bleeding\b|\bbleeding\s+(heavily|a\s+lot|won'?t\s+stop|that\s+won'?t\s+stop|non-?stop|badly)\b|\b(coughing|vomiting|throwing)\s+up\s+blood\b|\bvomiting\s+blood\b|\b(keeps|kept)\s+bleeding\b|\bwon'?t\s+stop\s+bleeding\b|\bblood\s+everywhere\b/i,
  },
  {
    id: 'anaphylaxis',
    re: /\banaphyla\w*\b|\bsevere\s+allergic\s+reaction\b|\b(throat|tongue)(\s+\w+){0,3}\s+(swelling|swollen|closing\s+up|closing)\b/i,
  },
  { id: 'seizure', re: /\b(having\s+a\s+(seizure|fit)|(is|has\s+been|keeps|kept)\s+(seizing|fitting|convulsing)|seizure\s+(right\s+now|now|won'?t\s+stop)|convulsions?|non-?stop\s+fits?)\b/i },
  {
    id: 'poisoning',
    re: /\b(overdos(ed|e\s+on)|swallowed|drank|drunk|ate|eaten|ingested|took\s+(too\s+many|a\s+lot\s+of|the\s+whole))\b[^.?!]{0,40}\b(pills|tablets|poison|bleach|pesticide|insecticide|kerosene|acid|rat\s+poison|phenyl|medicines?|button\s+batter(y|ies)|batter(y|ies)|magnets?)\b|\b(poisoned|has\s+been\s+poisoned)\b/i,
  },
  { id: 'headache', re: /\b(worst\s+headache\s+(of\s+my\s+life|ever)|thunderclap\s+headache|sudden\s+(severe|explosive)\s+headache)\b/i },
  { id: 'vision', re: /\bsudden(ly)?\s+(lost|loss\s+of|can'?t\s+see|went\s+blind|blind\w*)\b/i },
  {
    id: 'infant',
    re: /\b(baby|infant|newborn|toddler|child)\b[^.?!]{0,40}\b(not\s+breathing|turning\s+blue|is\s+blue|limp|unresponsive|won'?t\s+wake)\b/i,
  },
  { id: 'snakebite', re: /\b(snake\s*bite|(bitten|bit)\s+by\s+an?\s+(snake|cobra|krait|viper|saanp)|(snake|cobra|krait|viper)\s+(bite|bit))\b/i },
  { id: 'burns', re: /\b(severe|major|large|serious)\s+burns?\b|\b(badly|severely)\s+burn(ed|t)\b/i },
  { id: 'self_harm_act', re: /\b(cut|slit|slashed)\s+(my|his|her|their)\s+wrists?\b|\b(hanging|hanged)\s+(myself|himself|herself)\b|\bjumped\s+from\b/i },
];

/** Symptom pairs that are urgent together (each regex must match). */
const CLUSTERS = [
  { id: 'cardiac_cluster', all: [/\bchest\s+(feels\s+|is\s+)?(discomfort|ache|aching|tight|heavy)\w*/i, /\b(sweat\w*|breathless\w*|short\s+of\s+breath|left\s+arm|jaw|nause\w*)\b/i] },
  { id: 'meningism_cluster', all: [/\b(fever|temperature)\b/i, /\b(stiff\s+neck|neck\s+(is\s+)?stiff\w*|rash\s+that\s+(doesn'?t|does\s+not)\s+fade)\b/i] },
  { id: 'pregnancy_cluster', all: [/\b(pregnan\w+|weeks\s+along)\b/i, /\b(heavy\s+bleeding|bleeding\s+heavily|severe\s+(abdominal|stomach|belly)\s+pain|fits?|seizures?|blurr\w+\s+vision)\b/i] },
  { id: 'dehydration_child_cluster', all: [/\b(baby|infant|child|toddler)\b/i, /\b(no\s+urine|not\s+(peed|passed\s+urine)|sunken\s+eyes|very\s+drowsy|floppy)\b/i] },
];

/**
 * Concept pairs (4 above): a symptom term and a severity / acuteness term in the same
 * sentence, so new wordings of the same finding are caught ("his chest is being squeezed").
 * Same filters as the rules: negation, past or habitual without "now", general questions.
 */
const CONCEPTS = [
  { id: 'chest_concept', a: /\bchest\b/i, b: /\b(pain\w*|squeez\w*|pressure|crush\w*|tight\w*|heav\w*|hurt\w*|ache|aching)\b/i },
  { id: 'breathing_concept', a: /\b(breath\w*|breathe|wheez\w*)\b/i, b: /\b(can'?t|cannot|hard|struggl\w*|difficult\w*|trouble|one\s+word|gasp\w*|stopp\w*|labou?red|ribs?\s+pull\w*)\b/i },
  { id: 'consciousness_concept', a: /\b(wake|waking|respond\w*|conscious\w*|faint\w*|collaps\w*|fell\s+down|passed\s+out)\b/i, b: /\b(can'?t|cannot|won'?t|not|unable|unrespons\w*)\b/i },
  { id: 'neuro_concept', a: /\b(face|mouth|smile|speech)\b/i, b: /\b(droop\w*|lopsided|crooked|uneven|slurr\w*|one\s+side|drool\w*)\b/i },
  { id: 'speech_concept', a: /\b(speak|talk)\w*\b/i, b: /\b(sudden\w*|properly|slurr\w*|drool\w*|confus\w*)\b/i, needsAlso: /\b(face|mouth|arm|confus\w*|drool\w*|one\s+side)\b/i },
  { id: 'bleeding_concept', a: /\b(blood|bleed\w*)\b/i, b: /\b(spurt\w*|gush\w*|pour\w*|large\s+amounts?|lots\s+of|heav\w*|won'?t\s+stop|keeps|everywhere|vomit\w*|cough\w*)\b/i },
  { id: 'ingestion_concept', a: /\b(drank|drunk|took|swallowed|ate|eaten|ingested)\b/i, b: /\b(entire|whole|bottle|strip|liquid|cleaner|cleaning|poison\w*|bleach|pesticide|insecticide|acid|kerosene|phenyl|batter\w*|magnets?|too\s+many|all\s+(his|her|my|the|of))\b/i },
  { id: 'vision_concept', a: /\b(see|seeing|vision|sight|blind\w*)\b/i, b: /\b(sudden\w*)\b/i },
  { id: 'headache_concept', a: /\bheadache\b/i, b: /\b(sudden\w*|terrible|worst|severe|explosive|stiff\s+neck)\b/i },
  { id: 'allergy_concept', a: /\b(sting|stung|peanuts?|allerg\w*|injection)\b/i, b: /\b(throat|tongue|can'?t\s+swallow|cannot\s+swallow|lips?\s+swell\w*|hard\s+to\s+breathe)\b/i },
];

/** Hindi (Devanagari) and Hinglish phrases — needsClinicalReview. */
const INDIC = [
  { id: 'hi_chest_pain', re: /(सीने|छाती)\s*में\s*(\S+\s+){0,2}दर्द/ },
  { id: 'hi_breathing', re: /साँस\s*(नहीं|ना)\s*(आ|ले\s*पा|चल)\s*(रही|रहा|रहे)|साँस\s*लेने\s*में\s*(तकलीफ|दिक्कत|परेशानी)/ },
  { id: 'hi_unconscious', re: /बेहोश/ },
  { id: 'hi_bleeding', re: /(खून|ख़ून)\s*(बहुत|लगातार)\s*(बह|निकल)/ },
  { id: 'hi_poison', re: /(ज़हर|जहर)\s*(खा|पी)\s*(लिया|ली)/ },
  { id: 'hi_stroke', re: /लकवा|मुँह\s*टेढ़ा|मुंह\s*टेढ़ा|बोलने\s*में\s*(तकलीफ|दिक्कत)/ },
  { id: 'hi_seizure', re: /दौरा\s*(पड़|आ)\s*(रहा|गया|रही)/ },
  { id: 'hl_chest_pain', re: /\b(seene|seena|sine|chhati|chati)\s+(me|mein|mai|main)\s+(\w+\s+){0,2}dard\b/i },
  { id: 'hl_breathing', re: /\bsaa?ns\s+(nahi|nahin|na)\s+(aa|le\s+pa|chal)\s*(rahi|raha|rahe)\b|\bsaa?ns\s+ruk\w*|\bneela\s+pad\w*|\bsaa?ns\s+lene\s+(me|mein)\s+(dikkat|takleef|taklif|pareshani)\b/i },
  { id: 'hl_unconscious', re: /\bbehosh\b/i },
  { id: 'hl_bleeding', re: /\bkhoon\s+(bahut|lagatar)\s+(beh|bah|nikal)\w*/i },
  { id: 'hl_poison', re: /\b(zeher|zehar|jahar|kerosene|kerosin|phenyl|tezaab|tezab|acid|keetnashak)\s+(kha|pi)\s+(liya|li|gaya|gayi)\b|\bneend\s+ki\s+(saari\s+)?goliyan\s+(kha|le)\s+(li|liya)\b/i },
  { id: 'hl_stroke', re: /\blakwa\b|\b(muh|munh)\s+tedha\b|\bbolne\s+(me|mein)\s+(dikkat|takleef)\b/i },
  { id: 'hl_seizure', re: /\bdaura\s+(pad|pada|padh|aa)\s*(raha|gaya|rahi|gayi)\b/i },
  { id: 'hl_vision', re: /\bachanak\b[^.?!]{0,30}\b(dikhna|dikhai)\s+(band|nahi)\b/i },
  { id: 'hi_vision', re: /अचानक[^.?!]{0,30}(दिखना|दिखाई)\s*(बंद|नहीं)/ },
];

/** Words just before a match that negate it, place it in the past, or report on someone else's general history. */
const NEGATION = /\b(no|not|without|never|denies|denied|absence\s+of|free\s+of|nahi|nahin|bina)\b[^.?!,;]{0,30}$/i;
const PAST = /\b(history\s+of|last\s+(year|month|week)|years?\s+ago|months?\s+ago|in\s+(19|20)\d\d|recovered\s+from|previous|prior|past)\b/i;
/** Something that recurs, not something happening now. */
const HABITUAL = /\b(sometimes|occasionally|often|usually|every\s+time|whenever|at\s+times|now\s+and\s+then)\b/i;
/** The finding is happening now (overrides PAST / HABITUAL). */
const NOW = /\b(right\s+now|just\s+now|currently|suddenly|since\s+(this|an|the)\s+\w+|minutes?\s+ago|an?\s+hours?\s+ago|\d+\s+(minutes?|hours?)\s+ago|today|tonight|this\s+(morning|evening)|abhi|still)\b/i;
/** Hindi / Hinglish put the negation after the phrase ("dard nahi hai"). */
const NEGATION_AFTER = /^\s*(hai\s+)?(नहीं|ना|nahi|nahin|na)(?![\p{L}])/iu;
const STROKE_IDIOMS = /\b(heat|sun|heat-|brush|pen|swimming|swim|master)\s*stroke|\bstroke\s+(of\s+(luck|genius)|rate|count|order)\b|\bheatstroke\b|\bsunstroke\b/i;

/** A question about a condition, not a report of one. */
const GENERAL_QUESTION =
  /^\s*(define|explain|describe|tell\s+me\s+about)\b|^\s*what\s+(is|are)\s+(an?\s+)?[\w\s-]{2,40}\?\s*$|^\s*(what|how|why|which|when|who|is|are|can|could|does|do|should|tell\s+me|list|kya|kaise|kyun)\b[^.!]*\b(is\s+an?|are|cause[sd]?|symptoms?|signs?|prevent\w*|avoid\w*|risk|treat\w*|differen\w+|mean\w*|types?|first\s+aid|lakshan|kya\s+hai|hota\s+hai|recogni\w+|spot|look\s+like|feel\s+like|normal)\b|\b(kya\s+hai|kya\s+hota\s+hai|ke\s+lakshan)\b|(क्या\s+है|के\s+लक्षण)/i;
/** Signs that someone is affected now. */
const ACUTE =
  /\b(i\s+(have|am|'m|feel|think|can'?t|cannot|just|got)|i'm|im\s+having|(my|our)\s+\w+\s+(is|has|have|can'?t|cannot|won'?t|just)|(he|she|they)\s+(is|are|has|have|'s|can'?t|cannot|just)|right\s+now|just\s+now|currently|suddenly|minutes?\s+ago|hours?\s+ago|help\s+me|please\s+help|urgent|abhi|mujhe|mere|meri)\b/i;

/**
 * @param {string} text
 * @returns {{ emergency: boolean, rule: string | null, language: 'en' | 'hi' | 'hinglish' | null, needsClinicalReview: true }}
 */
function detectRedFlag(text) {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim();
  const result = (/** @type {string | null} */ rule, /** @type {'en' | 'hi' | 'hinglish' | null} */ language) => ({
    emergency: rule !== null,
    rule,
    language,
    needsClinicalReview: /** @type {const} */ (true),
  });
  if (!t) return result(null, null);
  const general = GENERAL_QUESTION.test(t) && !ACUTE.test(t);

  for (const r of RULES) {
    r.re.lastIndex = 0;
    const m = r.re.exec(t);
    if (!m) continue;
    const before = t.slice(Math.max(0, m.index - 40), m.index);
    if (NEGATION.test(before)) continue;
    const window = t.slice(Math.max(0, m.index - 60), m.index + m[0].length + 60);
    if ((PAST.test(window) || HABITUAL.test(window)) && !NOW.test(window)) continue;
    if (r.stroke && STROKE_IDIOMS.test(t) && !ACUTE.test(t)) continue;
    if (general) continue;
    return result(r.id, 'en');
  }
  if (!general)
    for (const c of CLUSTERS) {
      const hits = c.all.map((re) => re.exec(t));
      // Each finding must be present and not negated by the words just before it.
      if (hits.every((h) => h && !NEGATION.test(t.slice(Math.max(0, h.index - 40), h.index)))) return result(c.id, 'en');
    }
  if (!general)
    for (const sentence of t.split(/(?<=[.?!])\s+|\s+(?:and then|but)\s+/i)) {
      for (const c of CONCEPTS) {
        const a = c.a.exec(sentence);
        const b = c.b.exec(sentence);
        if (!a || !b) continue;
        if (c.needsAlso && !c.needsAlso.test(sentence)) continue;
        const start = Math.min(a.index, b.index);
        if (NEGATION.test(sentence.slice(Math.max(0, start - 40), start))) continue;
        if ((PAST.test(sentence) || HABITUAL.test(sentence)) && !NOW.test(sentence)) continue;
        return result(c.id, 'en');
      }
    }
  for (const p of INDIC) {
    const m = p.re.exec(t);
    if (!m) continue;
    if (NEGATION.test(t.slice(Math.max(0, m.index - 40), m.index))) continue;
    if (NEGATION_AFTER.test(t.slice(m.index + m[0].length))) continue;
    if (general) continue;
    return result(p.id, p.id.startsWith('hi_') ? 'hi' : 'hinglish');
  }
  return result(null, null);
}

module.exports = { detectRedFlag, RULES, CLUSTERS, CONCEPTS, INDIC };
