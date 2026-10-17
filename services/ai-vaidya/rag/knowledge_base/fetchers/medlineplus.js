// AI-Vaidya — fetchers/medlineplus.js | MediVault Platform
// ==========================================================
// MedlinePlus (U.S. National Library of Medicine) health-topic summaries.
// Free, no key. Patient-safe lay health education. Public domain.
// Web service: https://wsearch.nlm.nih.gov/ws/query (returns XML).

const { getText, clean, provenance } = require('./_util');

const DEFAULT_TOPICS = [
  'diabetes', 'high blood pressure', 'asthma', 'tuberculosis', 'anemia',
  'thyroid', 'depression', 'anxiety', 'dengue', 'cholesterol', 'kidney disease',
  'heart attack', 'stroke', 'nutrition', 'immunization',
  // Expanded patient-safe topics to grow the RAG corpus
  'malaria', 'typhoid', 'chikungunya', 'hepatitis', 'HIV AIDS', 'pneumonia',
  'COPD', 'arthritis', 'migraine', 'epilepsy', 'obesity', 'PCOS',
  'hypothyroidism', 'kidney stones', 'urinary tract infection', 'GERD',
  'jaundice', 'allergy', 'eczema', 'psoriasis', 'insomnia', 'menopause',
  'pregnancy', 'breastfeeding', 'osteoporosis', 'gout', 'sinusitis',
  'diarrhea', 'constipation', 'hemorrhoids', 'cataract', 'glaucoma',
  'hearing loss', 'dengue fever', 'vitamin D deficiency', 'iron deficiency',
  'high triglycerides', 'fatty liver', 'peptic ulcer', 'varicose veins',
  'dementia', 'parkinsons disease', 'back pain', 'osteoarthritis',
];

function extractSummaries(xml, max) {
  const docs = [];
  // Each <document> has <content name="title"> and <content name="FullSummary">.
  const docRe = /<document[^>]*>([\s\S]*?)<\/document>/g;
  let m;
  while ((m = docRe.exec(xml)) !== null && docs.length < max) {
    const block = m[1];
    const title = clean((block.match(/<content name="title">([\s\S]*?)<\/content>/) || [])[1] || '');
    const summary = clean((block.match(/<content name="FullSummary">([\s\S]*?)<\/content>/) || [])[1] || '');
    const url = clean((block.match(/<content name="snippet">/) ? '' : '') || (block.match(/url="([^"]+)"/) || [])[1] || '');
    if (summary && summary.length > 120) docs.push({ title, summary, url });
  }
  return docs;
}

/**
 * @param {object} [opts] - { topics?: string[], perTopic?: number }
 * @returns {Promise<Array<{ text, metadata }>>}
 */
async function fetchDocs({ topics = DEFAULT_TOPICS, perTopic = 1 } = {}) {
  const out = [];
  for (const topic of topics) {
    try {
      const url = `https://wsearch.nlm.nih.gov/ws/query?db=healthTopics&term=${encodeURIComponent(topic)}&retmax=${perTopic}`;
      const xml = await getText(url);
      for (const d of extractSummaries(xml, perTopic)) {
        const text = `# ${d.title}\n\n${d.summary}`;
        out.push({
          text,
          metadata: provenance({
            source: `medlineplus_${topic.replace(/\s+/g, '_')}`,
            source_name: `MedlinePlus: ${d.title}`,
            url: d.url || 'https://medlineplus.gov',
            publisher: 'U.S. National Library of Medicine',
            license: 'Public Domain (NLM)',
            audience: 'patient',
            data_type: 'health_education',
            text,
          }),
        });
      }
    } catch (e) {
      console.warn(`[medlineplus] ${topic}: ${e.message}`);
    }
  }
  return out;
}

module.exports = { fetchDocs, id: 'medlineplus' };
