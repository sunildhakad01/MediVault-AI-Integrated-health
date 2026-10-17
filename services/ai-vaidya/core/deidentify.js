// @ts-check
// AI-Vaidya — deidentify.js | MediVault Platform
// ===============================================
// De-identification at the boundary (brief Phase 11.2, B-14). Before anything derived from a
// question leaves this service (language models, embeddings, reranking, literature search),
// identifiers are replaced with stable placeholders: names, phone numbers, e-mail, address,
// ABHA, Aadhaar, MRN, hospital and clinician names; dates become relative ("about 3 months
// ago"). The answer is re-identified only on its way back to the API, which returns it to the
// user it authorised. The placeholder map never leaves this process.
//
// Two sources: the identifiers the API knows for this request (the patient in scope, the
// asker, their hospital and its clinicians) and patterns for what the user may have typed.
// A name typed without a title and unknown to the API is not detected (no NER): the patient
// context itself never carries names.

/** @typedef {'PATIENT' | 'PERSON' | 'HOSPITAL' | 'PHONE' | 'EMAIL' | 'ID' | 'ADDRESS'} Kind */
/** @typedef {{ kind: Kind, value: string }} Known */

const MONTHS = 'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';
const MONTH_INDEX = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const TITLES = 'Dr|Mr|Mrs|Ms|Miss|Shri|Shrimati|Smt|Sri|Kumari|Km|Master|Baby';
/** Name parts that are ordinary words in a health question: never redacted on their own. */
const COMMON = new Set(['patient', 'doctor', 'hospital', 'clinic', 'medical', 'health', 'care', 'centre', 'center', 'the', 'and', 'test', 'other', 'new', 'baby']);

/** Pattern rules, in order (the most specific first). */
const PATTERNS = /** @type {Array<{ kind: Kind, re: RegExp }>} */ ([
  { kind: 'EMAIL', re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g },
  // ABHA address (handle@abdm / @sbx).
  { kind: 'ID', re: /\b[A-Za-z0-9._-]{3,}@(?:abdm|sbx)\b/gi },
  // MediVault MRN.
  { kind: 'ID', re: /\bMV-[0-9A-Z]{10}\b/g },
  // ABHA number: 14 digits, usually 2-4-4-4.
  { kind: 'ID', re: /\b\d{2}[- ]?\d{4}[- ]?\d{4}[- ]?\d{4}\b/g },
  // Aadhaar: 12 digits, usually 4-4-4 (also a masked XXXX XXXX 1234).
  { kind: 'ID', re: /\b(?:\d{4}|[Xx*]{4})[- ]?(?:\d{4}|[Xx*]{4})[- ]?\d{4}\b/g },
  // Indian mobile numbers, with or without +91 / 0, spaced or not.
  { kind: 'PHONE', re: /(?:\+91[\s-]?|\b0)[6-9]\d{4}[\s-]?\d{5}\b/g },
  { kind: 'PHONE', re: /\b[6-9]\d{4}[\s-]?\d{5}\b/g },
]);

const DATE_PATTERNS = [
  /\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})\b/g, // 12/03/2024 (day first, as written in India)
  /\b(\d{4})-(\d{2})-(\d{2})\b/g, // 2024-03-12
  new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MONTHS})\\.?,?\\s+(\\d{4})\\b`, 'gi'), // 12 March 2024
  new RegExp(`\\b(${MONTHS})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\b`, 'gi'), // March 12, 2024
];

/** @param {string} s */
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** @param {string} m */
const monthOf = (m) => MONTH_INDEX.indexOf(m.slice(0, 3).toLowerCase());

/**
 * "about 3 months ago" / "in 2 weeks" relative to `now`.
 * @param {Date} d @param {number} now
 */
function relative(d, now) {
  // Calendar days, in UTC on both sides (the date itself carries no time of day).
  const today = new Date(now);
  const days = Math.round((Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()) - d.getTime()) / 86_400_000);
  const future = days < 0;
  const n = Math.abs(days);
  const span =
    n === 0
      ? null
      : n < 14
        ? `${n} day${n === 1 ? '' : 's'}`
        : n < 60
          ? `${Math.round(n / 7)} weeks`
          : n < 730
            ? `${Math.round(n / 30.4)} months`
            : `${Math.round(n / 365.25)} years`;
  if (!span) return 'today';
  return future ? `in about ${span}` : `about ${span} ago`;
}

/**
 * @param {{ known?: Known[], now?: number }} [opts]
 */
function createDeidentifier({ known = [], now = Date.now() } = {}) {
  /** @type {Map<string, string>} kind:value → placeholder */
  const byValue = new Map();
  /** @type {Map<string, string>} placeholder → original */
  const original = new Map();
  /** @type {Record<string, number>} */
  const counters = {};
  let dates = 0;

  /** @param {Kind} kind @param {string} value @param {string} [canonical] the value to restore */
  const placeholderFor = (kind, value, canonical = value) => {
    const key = `${kind}:${value.toLowerCase().replace(/[\s-]/g, '')}`;
    const hit = byValue.get(key);
    if (hit) return hit;
    counters[kind] = (counters[kind] ?? 0) + 1;
    const ph = kind === 'PATIENT' ? (counters[kind] === 1 ? '[PATIENT]' : `[PATIENT_${counters[kind]}]`) : `[${kind}_${counters[kind]}]`;
    byValue.set(key, ph);
    original.set(ph, canonical);
    return ph;
  };

  // Known identifiers: the full value and, for names, each part of three letters or more
  // (all parts of one name share its placeholder). Longest first, so a full name wins over
  // its parts.
  /** @type {Array<{ re: RegExp, ph: string }>} */
  const knownRules = [];
  for (const k of known) {
    const value = String(k.value ?? '').trim();
    if (value.length < 3) continue;
    const ph = placeholderFor(k.kind, value);
    const variants = new Set([value]);
    if (k.kind === 'PATIENT' || k.kind === 'PERSON') {
      for (const part of value.split(/\s+/)) {
        const bare = part.replace(/[.,]/g, '');
        if (bare.length >= 3 && !COMMON.has(bare.toLowerCase()) && !new RegExp(`^(?:${TITLES})$`, 'i').test(bare))
          variants.add(bare);
      }
    }
    if (k.kind === 'PHONE') {
      const digits = value.replace(/\D/g, '').slice(-10);
      if (digits.length === 10) variants.add(digits);
    }
    for (const v of variants) {
      const body = k.kind === 'PHONE' ? v.split('').map(escape).join('[\\s-]?') : escape(v).replace(/\s+/g, '\\s+');
      // eslint-disable-next-line security/detect-non-literal-regexp -- escaped identifier from the API
      knownRules.push({ re: new RegExp(`(?<![\\w@])${body}(?![\\w@])`, 'gi'), ph });
    }
  }
  knownRules.sort((a, b) => b.re.source.length - a.re.source.length);

  /** @param {string} text */
  function redact(text) {
    if (!text) return text;
    let out = String(text);
    for (const r of knownRules) out = out.replace(r.re, r.ph);
    // Titled names ("Dr Mehta", "Smt. Sunita Devi") the API did not list.
    out = out.replace(new RegExp(`\\b(${TITLES})\\.?\\s+((?:[A-Z][a-z]+)(?:\\s+[A-Z][a-z]+){0,2})\\b`, 'g'), (_m, title, name) => `${title} ${placeholderFor('PERSON', name)}`);
    for (const p of PATTERNS) out = out.replace(p.re, (m) => placeholderFor(p.kind, m));
    out = redactDates(out);
    return out;
  }

  /** @param {string} text */
  function redactDates(text) {
    let out = text;
    DATE_PATTERNS.forEach((re, i) => {
      out = out.replace(re, (m, a, b, c) => {
        /** @type {Date | null} */
        let d = null;
        if (i === 0) d = new Date(Date.UTC(Number(c), Number(b) - 1, Number(a)));
        else if (i === 1) d = new Date(Date.UTC(Number(a), Number(b) - 1, Number(c)));
        else if (i === 2) d = new Date(Date.UTC(Number(c), monthOf(b), Number(a)));
        else d = new Date(Date.UTC(Number(c), monthOf(a), Number(b)));
        if (!d || Number.isNaN(d.getTime())) return m;
        dates += 1;
        const ph = `[DATE_${dates}`;
        original.set(ph, m);
        return `${ph}, ${relative(d, now)}]`;
      });
    });
    return out;
  }

  /**
   * Every string inside a JSON-like value (the patient context). ISO dates become relative.
   * @template T
   * @param {T} value
   * @returns {T}
   */
  function redactDeep(value) {
    if (typeof value === 'string') return /** @type {T} */ (/** @type {unknown} */ (redact(value)));
    if (Array.isArray(value)) return /** @type {T} */ (/** @type {unknown} */ (value.map((v) => redactDeep(v))));
    if (value && typeof value === 'object') {
      /** @type {Record<string, unknown>} */
      const out = {};
      for (const [k, v] of Object.entries(value)) out[k] = redactDeep(v);
      return /** @type {T} */ (out);
    }
    return value;
  }

  /** Puts the originals back into an answer. @param {string} text */
  function reidentify(text) {
    if (!text) return text;
    return String(text)
      .replace(/\[DATE_(\d+)[^\]]*\]/g, (m, n) => original.get(`[DATE_${n}`) ?? m)
      .replace(/\[(?:PATIENT|PERSON|HOSPITAL|PHONE|EMAIL|ID|ADDRESS)_?\d{0,4}\]/g, (m) => original.get(m) ?? m);
  }

  return { redact, redactDeep, reidentify, size: () => original.size };
}

/** A placeholder this module writes (in a question or an answer). */
const PLACEHOLDER = /\[(?:PATIENT|PERSON|HOSPITAL|PHONE|EMAIL|ID|ADDRESS|DATE)_?\d{0,4}[\],]/;

/**
 * Whether text carries anything personal: a placeholder (so it was about someone) or an
 * identifier pattern that slipped through. Run before any cache write (Phase 11.3).
 * @param {unknown} text
 */
function containsPhi(text) {
  const t = String(text ?? '');
  if (PLACEHOLDER.test(t)) return true;
  return PATTERNS.some((p) => {
    p.re.lastIndex = 0;
    const hit = p.re.test(t);
    p.re.lastIndex = 0;
    return hit;
  });
}

module.exports = { createDeidentifier, relative, containsPhi };
