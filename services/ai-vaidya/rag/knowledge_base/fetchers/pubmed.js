// AI-Vaidya — fetchers/pubmed.js | MediVault Platform
// =====================================================
// PubMed/MEDLINE abstracts via NCBI E-utilities. Free (optional NCBI_API_KEY
// for higher rate). Clinician-audience literature. Flag as peer-reviewed.
// esearch → efetch(abstract). https://eutils.ncbi.nlm.nih.gov/entrez/eutils/

const { getJSON, getText, clean, provenance, sleep } = require('./_util');

const DEFAULT_QUERIES = [
  'type 2 diabetes management guideline',
  'hypertension treatment guideline',
  'metformin renal impairment',
  'asthma management GINA',
  'COPD GOLD guideline management',
  'heart failure treatment guideline',
  'chronic kidney disease management',
  'community acquired pneumonia antibiotics',
  'stroke acute management guideline',
  'depression treatment first line',
  'hypothyroidism levothyroxine dosing',
  'anemia iron deficiency treatment',
  'dengue fever management WHO',
  'tuberculosis treatment regimen India',
];

const KEY = process.env.NCBI_API_KEY ? `&api_key=${process.env.NCBI_API_KEY}` : '';

async function fetchDocs({ queries = DEFAULT_QUERIES, perQuery = 1 } = {}) {
  const out = [];
  for (const q of queries) {
    try {
      const esearch = `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=pubmed&term=${encodeURIComponent(q)}&retmax=${perQuery}&retmode=json&sort=relevance${KEY}`;
      const ids = (await getJSON(esearch))?.esearchresult?.idlist || [];
      if (ids.length === 0) continue;

      const efetch = `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=pubmed&id=${ids.join(',')}&rettype=abstract&retmode=text${KEY}`;
      const abstractText = clean(await getText(efetch));
      if (!abstractText || abstractText.length < 200) continue;

      const text = `# PubMed abstract(s): ${q}\n\n${abstractText.slice(0, 2000)}`;
      out.push({
        text,
        metadata: provenance({
          source: `pubmed_${ids[0]}`,
          source_name: `PubMed: ${q}`,
          url: `https://pubmed.ncbi.nlm.nih.gov/${ids[0]}/`,
          publisher: 'NCBI / NLM (PubMed)',
          license: 'Abstract — NLM terms',
          audience: 'clinician',
          data_type: 'research_abstract',
          evidence_level: 'peer_reviewed',
          text,
        }),
      });
      await sleep(400); // NCBI: <=3 req/s without key
    } catch (e) {
      console.warn(`[pubmed] ${q}: ${e.message}`);
    }
  }
  return out;
}

module.exports = { fetchDocs, id: 'pubmed' };
