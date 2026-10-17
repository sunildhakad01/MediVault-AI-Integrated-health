// AI-Vaidya — fetchers/_util.js | MediVault Platform
// =====================================================
// Shared helpers for external corpus fetchers (Roadmap Part E / A1 ingestion).
// Every fetched document carries provenance per E1: source, url, publisher,
// licence, fetched date, jurisdiction, dataType, audience, and a SHA-256 of the
// raw text (tamper-evident: the corpus manifest records it).

const crypto = require('crypto');

async function getJSON(url, { timeout = 20000, headers = {} } = {}) {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(timeout) });
  if (!res.ok) throw new Error(`${res.status} ${url.slice(0, 80)}`);
  return res.json();
}

async function getText(url, { timeout = 20000, headers = {} } = {}) {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(timeout) });
  if (!res.ok) throw new Error(`${res.status} ${url.slice(0, 80)}`);
  return res.text();
}

function sha256(text) {
  return crypto.createHash('sha256').update(text || '').digest('hex');
}

const ENTITIES = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };

/**
 * Plain text from HTML-ish source text (MedlinePlus / openFDA). Entities are decoded FIRST:
 * MedlinePlus escapes its markup (`&lt;span class="qt0"&gt;`), and stripping tags before
 * decoding left `span class="qt0" Diabetes /span` in 830 chunks (D-5). Leftover fragments of
 * that kind are removed too.
 */
function clean(text) {
  return (text || '')
    .replace(/&(lt|gt|amp|quot|apos|nbsp|#39);/gi, (_m, e) => ENTITIES[e.toLowerCase()] ?? ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&[a-z]+;|&#\d+;/gi, ' ')
    .replace(/(^|\s)span\s+class="[^"]*"(?=\s|$)/gi, ' ')
    .replace(/(^|\s)\/span(?=\s|$)/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Tag names MedlinePlus escapes into its summaries (left behind as bare words by the old clean). */
const MEDLINE_TAGS = 'p|ul|ol|li|em|strong|b|i|br|h[1-6]|span|div|a';

/**
 * Removes only the leftover markup fragments (D-5) from already-stored text, keeping its line
 * breaks and Markdown structure (`clean` collapses whitespace; this is for existing chunks).
 * `medline`: also remove bare tag words ("diabetes ? p Diabetes") — only for MedlinePlus
 * chunks, where a lone "p" or "i" is markup, not a p-value.
 * @param {unknown} text
 * @param {{ medline?: boolean }} [opts]
 */
function stripFragments(text, { medline = false } = {}) {
  let out = String(text ?? '')
    .replace(/&(lt|gt|amp|quot|apos|nbsp|#39);/gi, (_m, e) => ENTITIES[e.toLowerCase()] ?? ' ')
    .replace(/<\/?[a-z][^>]*>/gi, ' ')
    .replace(/(^|[ \t])span\s+class="[^"]*"(?=[\s:.,;)]|$)/gim, '$1')
    .replace(/(^|[ \t])\/span(?=[\s:.,;)]|$)/gim, '$1');
  if (medline)
    out = out
      .replace(new RegExp(`(^|[ \\t])\\/?(${MEDLINE_TAGS})(\\s+class="[^"]*")?(?=[\\s:.,;)]|$)`, 'gim'), '$1')
      .replace(/[ \t]+([,.;:?!])/g, '$1');
  return out
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/:\s*:/g, ':')
    .trim();
}

/**
 * Wrap fetched content with standard provenance metadata (E1 onboarding).
 */
function provenance(base) {
  return {
    source: base.source,
    source_name: base.source_name,
    url: base.url,
    publisher: base.publisher,
    license: base.license,
    jurisdiction: base.jurisdiction || 'global',
    audience: base.audience,
    data_type: base.data_type,
    evidence_level: base.evidence_level || null,
    fetched_at: new Date().toISOString(),
    content_sha256: sha256(base.text),
  };
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

module.exports = { getJSON, getText, sha256, clean, stripFragments, provenance, sleep };
