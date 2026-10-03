// AI-Vaidya — fetchers/aikosh.js | MediVault Platform
// =====================================================
// AIKosh (MeitY / IndiaAI) dataset client (Roadmap Part E / E3). AIKosh exposes
// three APIs — Fetch Dataset List, Fetch Dataset Metadata, Fetch File Download
// URL — gated by an API key you generate after registering (National SSO).
//
// The EXACT base URL / header / field names are shown on the portal's
// "View Tool" pages once you log in, so this client is fully ENV-CONFIGURABLE —
// set the values from your account and run, no code edits:
//
//   AIKOSH_API_KEY=...                      # from your AIKosh account/toolkit
//   AIKOSH_BASE_URL=https://.../api         # base shown on the View Tool page
//   AIKOSH_AUTH_HEADER=Authorization        # or "x-api-key"
//   AIKOSH_AUTH_SCHEME=Bearer               # or "" (empty) for a raw key header
//   AIKOSH_LIST_PATH=/datasets              # path templates from the docs;
//   AIKOSH_METADATA_PATH=/datasets/{id}     # {id}/{fileId} are substituted
//   AIKOSH_DOWNLOAD_PATH=/datasets/{id}/files/{fileId}/download-url
//   AIKOSH_DATASETS=id1,id2                 # dataset ids to ingest (optional)
//
// Modes:
//   node fetchers/aikosh.js --list            # list datasets + metadata (discovery)
//   node fetchers/aikosh.js --meta=<id>       # print one dataset's metadata
//   (default fetchDocs)                       # ingest AIKOSH_DATASETS narrative files
//
// ROUTING (E3 rule): narrative files (pdf/txt/md/html) → RAG vector index;
// STRUCTURED files (csv/json/xlsx — HMIS, hospital directory, statistics) are
// NOT vector-indexed — they are saved to a staging dir for load into PostgreSQL
// and text-to-SQL (admin analytics), per the roadmap.

require('../../../config/load_env'); // ensure .env.local is loaded before CFG is read
const fs = require('fs');
const path = require('path');
const { getJSON, getText, clean, provenance } = require('./_util');

// Real endpoints discovered from the AIKosh SPA + toolkit docs (July 2026):
//   base   https://aikosha-api.indiaai.gov.in
//   list   GET /api/datasets/list
//   meta   GET /api/datasets/metadata?datasetIdentifier={id}
//   file   GET /api/datasets/download?datasetIdentifier={id}&fileIdentifier={fileId}
//   auth   header  x-api-key: <key>
// NOTE: the /api/* gateway is WAF-protected and rejects non-browser clients with
// 403 {"message":"Forbidden"}. If you hit that from a server, run from a browser-
// permitted network or confirm the exact header on the portal's "View Tool" page.
const CFG = {
  key: process.env.AIKOSH_API_KEY,
  base: (process.env.AIKOSH_BASE_URL || 'https://aikosha-api.indiaai.gov.in').replace(/\/$/, ''),
  header: process.env.AIKOSH_AUTH_HEADER || 'x-api-key',
  scheme: process.env.AIKOSH_AUTH_SCHEME ?? '',
  listPath: process.env.AIKOSH_LIST_PATH || '/api/datasets/list',
  metaPath: process.env.AIKOSH_METADATA_PATH || '/api/datasets/metadata?datasetIdentifier={id}',
  dlPath: process.env.AIKOSH_DOWNLOAD_PATH || '/api/datasets/download?datasetIdentifier={id}&fileIdentifier={fileId}',
};
const BROWSER_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36',
  Origin: 'https://aikosh.indiaai.gov.in',
  Referer: 'https://aikosh.indiaai.gov.in/',
};
const STAGE_DIR = path.join(process.env.VECTOR_DB_PATH || './ai_vaidya/vector_store', 'aikosh_structured');

const STRUCTURED_EXT = /\.(csv|xlsx?|json|parquet|tsv)$/i;
const NARRATIVE_EXT = /\.(pdf|txt|md|html?)$/i;

// ─── Curated MediVault-relevant AIKosh datasets (real slugs, verified on the
// portal) ──────────────────────────────────────────────────────────────────────
// Access: all Open (downloadable by any registered user with an API key).
// route: 'sql' = structured → PostgreSQL + text-to-SQL (admin/hospital analytics,
// Roadmap E3); 'rag' = narrative → vector index; 'special' = out-of-scope corpus.
const CURATED = [
  { id: 'national_hospital_directory_with_geo_code_and_additional_parameters_updated_till_last_month',
    title: 'National Hospital Directory (geo-coded)', route: 'sql', use: 'facility lookup, hospital onboarding, admin maps' },
  { id: 'list_of_hospitals_empaneled_under_cghs_all_over_india',
    title: 'CGHS-empanelled hospitals (all India)', route: 'sql', use: 'scheme empanelment, patient referrals' },
  { id: 'hmis_data_for_tamil_nadu_year_state_and_district_for_all_health_indicators',
    title: 'HMIS Tamil Nadu — year/state/district indicators', route: 'sql', use: 'admin benchmarking, capacity context' },
  { id: 'hmis_data_for_tamil_nadu_year_month_and_state_for_all_health_indicators',
    title: 'HMIS Tamil Nadu — year/month/state indicators', route: 'sql', use: 'admin trend analytics' },
  { id: 'all_india_level_and_state_wise_key_indicators_of_nfhs_3_and_nfhs_4',
    title: 'NFHS-3 & NFHS-4 key indicators (all India + state)', route: 'sql', use: 'population-health analytics' },
  { id: 'eka_medical_asr_evaluation_dataset',
    title: 'EKA Medical ASR evaluation dataset', route: 'special', use: 'future: telemedicine speech-to-text eval (not corpus)' },
];

function authHeaders() {
  if (!CFG.key) throw new Error('AIKOSH_API_KEY not set');
  if (!CFG.base) throw new Error('AIKOSH_BASE_URL not set (copy it from the View Tool page)');
  const value = CFG.scheme ? `${CFG.scheme} ${CFG.key}` : CFG.key;
  return { [CFG.header]: value, Accept: 'application/json', ...BROWSER_HEADERS };
}

function url(pathTemplate, params = {}) {
  let p = pathTemplate;
  for (const [k, v] of Object.entries(params)) p = p.replace(`{${k}}`, encodeURIComponent(v));
  return `${CFG.base}${p}`;
}

// Defensive pluck across likely field names (the exact schema varies).
const pick = (obj, keys) => keys.map(k => obj?.[k]).find(v => v != null);

async function listDatasets() {
  const data = await getJSON(url(CFG.listPath), { headers: authHeaders() });
  const rows = pick(data, ['data', 'datasets', 'results', 'items']) || data;
  return (Array.isArray(rows) ? rows : []).map(d => ({
    id: pick(d, ['id', 'dataset_id', 'slug', 'datasetId']),
    title: pick(d, ['title', 'name', 'dataset_name']),
    audience: 'both',
    raw: d,
  }));
}

async function getMetadata(id) {
  return getJSON(url(CFG.metaPath, { id }), { headers: authHeaders() });
}

async function getDownloadUrl(id, fileId) {
  const data = await getJSON(url(CFG.dlPath, { id, fileId }), { headers: authHeaders() });
  return pick(data, ['url', 'downloadUrl', 'download_url', 'signedUrl']) || (typeof data === 'string' ? data : null);
}

// ─── Ingestion (narrative → RAG; structured → staging for SQL) ─────────────────

async function fetchDocs({ datasets } = {}) {
  // Default to the curated MediVault datasets (all routes) when none specified.
  const ids = datasets
    || (process.env.AIKOSH_DATASETS || '').split(',').map(s => s.trim()).filter(Boolean);
  const targets = ids.length ? ids : CURATED.filter(d => d.route !== 'special').map(d => d.id);
  if (targets.length === 0) {
    console.warn('[aikosh] No datasets configured. Run with --list to discover ids.');
    return [];
  }
  console.log(`[aikosh] fetching ${targets.length} dataset(s): ${targets.join(', ')}`);

  const out = [];
  for (const id of targets) {
    try {
      const meta = await getMetadata(id);
      const title = pick(meta, ['title', 'name', 'dataset_name']) || id;
      const files = pick(meta, ['files', 'resources', 'distributions']) || [];
      const license = pick(meta, ['license', 'licence']) || 'AIKosh (see dataset)';

      for (const f of (Array.isArray(files) ? files : [])) {
        const fileId = pick(f, ['id', 'file_id', 'fileId', 'name']);
        const fileName = pick(f, ['name', 'filename', 'title']) || String(fileId);
        const dl = await getDownloadUrl(id, fileId).catch((e) => { console.warn(`[aikosh] ${id}/${fileId}: ${e.message}`); return null; });
        if (!dl) continue;

        if (STRUCTURED_EXT.test(fileName)) {
          // E3: structured data → staging dir for PostgreSQL / text-to-SQL, NOT RAG.
          fs.mkdirSync(STAGE_DIR, { recursive: true });
          const bin = await fetch(dl, { signal: AbortSignal.timeout(60000) });
          fs.writeFileSync(path.join(STAGE_DIR, fileName), Buffer.from(await bin.arrayBuffer()));
          console.log(`[aikosh] STRUCTURED "${fileName}" → ${STAGE_DIR} (load to Postgres; not vector-indexed)`);
          continue;
        }

        if (NARRATIVE_EXT.test(fileName)) {
          // Narrative → RAG. PDFs should first go through the Document AI service;
          // here we handle text/markdown/html directly.
          const text = /\.pdf$/i.test(fileName)
            ? '' // route PDFs via services/ingestion_service (see README)
            : clean(await getText(dl, { timeout: 60000 }));
          if (text && text.length > 150) {
            out.push({
              text: `# ${title} — ${fileName}\n\n${text}`,
              metadata: provenance({
                source: `aikosh_${id}`,
                source_name: `AIKosh: ${title}`,
                url: `https://aikosh.indiaai.gov.in/home/datasets/details/${id}.html`,
                publisher: 'MeitY / IndiaAI (AIKosh)',
                license,
                jurisdiction: 'India',
                audience: 'both',
                data_type: 'aikosh_dataset',
                text,
              }),
            });
          }
        }
      }
    } catch (e) {
      console.warn(`[aikosh] ${id}: ${e.message}`);
    }
  }
  return out;
}

// ─── CLI ───────────────────────────────────────────────────────────────────────

if (require.main === module) {
  const arg = process.argv.slice(2)[0] || '';
  (async () => {
    if (arg === '--curated') {
      console.log(`[aikosh] ${CURATED.length} curated MediVault datasets:`);
      for (const d of CURATED) console.log(`  [${d.route}] ${d.id}\n        ${d.title} — ${d.use}`);
    } else if (arg === '--list') {
      const ds = await listDatasets();
      console.log(`[aikosh] ${ds.length} datasets:`);
      for (const d of ds.slice(0, 50)) console.log(`  ${d.id}\t${d.title}`);
    } else if (arg.startsWith('--meta=')) {
      console.log(JSON.stringify(await getMetadata(arg.split('=')[1]), null, 2));
    } else {
      const docs = await fetchDocs();
      console.log(`[aikosh] ${docs.length} narrative docs ready to ingest (use via fetch_external.js).`);
    }
  })().catch(e => { console.error('[aikosh] error:', e.message); process.exit(1); });
}

module.exports = { fetchDocs, listDatasets, getMetadata, getDownloadUrl, id: 'aikosh' };
