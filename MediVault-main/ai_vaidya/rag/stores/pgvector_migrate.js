// AI-Vaidya — pgvector_migrate.js | MediVault Platform
// =======================================================
// Provision the pgvector schema and copy the JSON store into Postgres (A5).
//
//   VECTOR_DB_TYPE=pgvector node ai_vaidya/rag/stores/pgvector_migrate.js
//
// Requires a running Postgres (DATABASE_URL) with the `vector` extension
// available. Reads the current ai_vaidya/vector_store/store.json (whatever
// embedding provider produced it) and infers the vector dimension from it, so
// gemini (3072) and local (384) stores both migrate correctly.

require('../../config/load_env');
const fs = require('fs');
const path = require('path');
const pg = require('./pgvector_store');

const STORE_FILE = path.resolve(__dirname, '../../vector_store/store.json');

async function main() {
  if ((process.env.VECTOR_DB_TYPE || '').toLowerCase() !== 'pgvector') {
    console.error('[pg-migrate] Set VECTOR_DB_TYPE=pgvector to run this migration.');
    process.exit(2);
  }
  if (!fs.existsSync(STORE_FILE)) {
    console.error(`[pg-migrate] No JSON store at ${STORE_FILE}. Run sources.js --reset first.`);
    process.exit(2);
  }

  const docs = JSON.parse(fs.readFileSync(STORE_FILE, 'utf8'));
  if (docs.length === 0) { console.error('[pg-migrate] Store is empty.'); process.exit(2); }

  const dim = docs[0].embedding?.length;
  if (!dim) { console.error('[pg-migrate] First doc has no embedding.'); process.exit(2); }

  // Guard: all vectors must share the dimension (pgvector columns are fixed-dim).
  const mixed = docs.some(d => d.embedding?.length !== dim);
  if (mixed) {
    console.error(`[pg-migrate] Mixed embedding dimensions detected — rebuild the store first (sources.js --reset).`);
    process.exit(2);
  }

  console.log(`[pg-migrate] Provisioning schema (vector dim=${dim})...`);
  await pg.init(dim);

  console.log('[pg-migrate] Clearing shared corpus (patient records preserved)...');
  await pg.clear({ keepPatientRecords: true });

  console.log(`[pg-migrate] Inserting ${docs.length} chunks...`);
  // Insert in batches to keep transactions modest.
  const BATCH = 100;
  for (let i = 0; i < docs.length; i += BATCH) {
    await pg.addDocuments(docs.slice(i, i + BATCH));
    process.stdout.write(`\r[pg-migrate] ${Math.min(i + BATCH, docs.length)}/${docs.length}`);
  }
  const n = await pg.count();
  console.log(`\n[pg-migrate] Done. Rows in Postgres: ${n}`);
  process.exit(0);
}

main().catch(err => { console.error('\n[pg-migrate] Failed:', err.message); process.exit(1); });
