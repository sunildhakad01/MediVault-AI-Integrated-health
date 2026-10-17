// AI-Vaidya — fetchers/openfda.js | MediVault Platform
// ======================================================
// openFDA drug labels (indications, dosage, warnings, contraindications).
// Free, no key (rate-limited; set OPENFDA_API_KEY for higher limits).
// Clinician-audience drug reference. https://api.fda.gov/drug/label.json

const { getJSON, clean, provenance, sleep } = require('./_util');

const DEFAULT_DRUGS = [
  'metformin', 'amlodipine', 'atorvastatin', 'amoxicillin', 'azithromycin',
  'losartan', 'ramipril', 'empagliflozin', 'insulin glargine', 'acetaminophen',
  'ibuprofen', 'albuterol', 'sertraline', 'levothyroxine', 'doxycycline',
  // Expanded common drugs to grow the clinician drug-reference corpus
  'omeprazole', 'pantoprazole', 'cetirizine', 'montelukast', 'prednisone',
  'metoprolol', 'clopidogrel', 'warfarin', 'glimepiride', 'sitagliptin',
  'telmisartan', 'rosuvastatin', 'levofloxacin', 'ceftriaxone', 'ondansetron',
  'tramadol', 'gabapentin', 'pregabalin', 'escitalopram', 'fluoxetine',
  'aspirin', 'clopidogrel', 'furosemide', 'spironolactone', 'hydrochlorothiazide',
  'dapagliflozin', 'liraglutide', 'insulin aspart', 'budesonide', 'fluticasone',
  'ciprofloxacin', 'metronidazole', 'clarithromycin', 'diclofenac', 'naproxen',
];

function field(rec, key) {
  const v = rec?.[key];
  return Array.isArray(v) ? clean(v.join(' ')) : clean(v || '');
}

async function fetchDocs({ drugs = DEFAULT_DRUGS } = {}) {
  const key = process.env.OPENFDA_API_KEY ? `&api_key=${process.env.OPENFDA_API_KEY}` : '';
  const out = [];
  for (const drug of drugs) {
    try {
      const url = `https://api.fda.gov/drug/label.json?search=openfda.generic_name:${encodeURIComponent(drug)}&limit=1${key}`;
      const data = await getJSON(url);
      const rec = data?.results?.[0];
      if (!rec) continue;

      const name = (rec.openfda?.generic_name?.[0] || drug);
      const brand = (rec.openfda?.brand_name?.[0] || '');
      const parts = [
        `# ${name}${brand ? ` (${brand})` : ''}`,
        field(rec, 'indications_and_usage') && `## Indications\n${field(rec, 'indications_and_usage').slice(0, 800)}`,
        field(rec, 'dosage_and_administration') && `## Dosage\n${field(rec, 'dosage_and_administration').slice(0, 800)}`,
        field(rec, 'contraindications') && `## Contraindications\n${field(rec, 'contraindications').slice(0, 500)}`,
        field(rec, 'warnings') && `## Warnings\n${field(rec, 'warnings').slice(0, 600)}`,
        field(rec, 'drug_interactions') && `## Interactions\n${field(rec, 'drug_interactions').slice(0, 500)}`,
      ].filter(Boolean);
      if (parts.length < 2) continue;

      const text = parts.join('\n\n');
      out.push({
        text,
        metadata: provenance({
          source: `openfda_${drug.replace(/\s+/g, '_')}`,
          source_name: `openFDA label: ${name}`,
          url: 'https://open.fda.gov/apis/drug/label/',
          publisher: 'U.S. FDA (openFDA)',
          license: 'Public Domain / CC0',
          audience: 'clinician',
          data_type: 'drug_label',
          text,
        }),
      });
      await sleep(250); // gentle on the rate limit
    } catch (e) {
      console.warn(`[openfda] ${drug}: ${e.message}`);
    }
  }
  return out;
}

module.exports = { fetchDocs, id: 'openfda' };
