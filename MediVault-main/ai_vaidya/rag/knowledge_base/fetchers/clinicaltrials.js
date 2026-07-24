// AI-Vaidya — fetchers/clinicaltrials.js | MediVault Platform
// =============================================================
// ClinicalTrials.gov API v2 — trial summaries by condition. Free, no key.
// Clinician-audience research context. https://clinicaltrials.gov/api/v2/studies

const { getJSON, clean, provenance } = require('./_util');

const DEFAULT_CONDITIONS = [
  'type 2 diabetes', 'hypertension', 'asthma', 'chronic kidney disease', 'tuberculosis',
  'COPD', 'heart failure', 'stroke', 'depression', 'breast cancer',
  'coronary artery disease', 'obesity', 'hypothyroidism', 'anemia', 'dengue',
];

async function fetchDocs({ conditions = DEFAULT_CONDITIONS, perCondition = 2 } = {}) {
  const out = [];
  for (const cond of conditions) {
    try {
      const url = `https://clinicaltrials.gov/api/v2/studies?query.cond=${encodeURIComponent(cond)}&pageSize=${perCondition}&fields=protocolSection`;
      const data = await getJSON(url);
      for (const study of (data?.studies || [])) {
        const p = study.protocolSection || {};
        const title = clean(p.identificationModule?.briefTitle || '');
        const summary = clean(p.descriptionModule?.briefSummary || '');
        const status = p.statusModule?.overallStatus || '';
        const nct = p.identificationModule?.nctId || '';
        if (!summary || summary.length < 120) continue;

        const text = `# ${title}\n\nStatus: ${status}\nCondition: ${cond}\n\n${summary.slice(0, 1200)}`;
        out.push({
          text,
          metadata: provenance({
            source: `ctgov_${nct || cond.replace(/\s+/g, '_')}`,
            source_name: `ClinicalTrials.gov: ${title.slice(0, 60)}`,
            url: nct ? `https://clinicaltrials.gov/study/${nct}` : 'https://clinicaltrials.gov',
            publisher: 'ClinicalTrials.gov (NIH)',
            license: 'Public Domain',
            audience: 'clinician',
            data_type: 'clinical_trial',
            evidence_level: 'trial',
            text,
          }),
        });
      }
    } catch (e) {
      console.warn(`[clinicaltrials] ${cond}: ${e.message}`);
    }
  }
  return out;
}

module.exports = { fetchDocs, id: 'clinicaltrials' };
