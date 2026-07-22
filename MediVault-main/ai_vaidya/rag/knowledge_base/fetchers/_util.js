// AI-Vaidya — fetchers/_util.js | MediVault Platform
// =====================================================
// Shared helpers for external corpus fetchers (Roadmap Part E / A1 ingestion).
// Every fetched document carries provenance per E1: source, url, publisher,
// licence, fetched date, jurisdiction, dataType, audience, and a SHA-256 of the
// raw text (tamper-evident; ready for the Fabric corpus-manifest anchor).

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

// Strip HTML tags / collapse whitespace (MedlinePlus/openFDA return HTML-ish text).
function clean(text) {
  return (text || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&[a-z]+;/gi, ' ')
    .replace(/\s+/g, ' ')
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

module.exports = { getJSON, getText, sha256, clean, provenance, sleep };
