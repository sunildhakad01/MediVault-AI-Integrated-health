// AI-Vaidya — structured/load_csv.js | MediVault Platform
// =========================================================
// Load a structured dataset (CSV) into PostgreSQL for admin/hospital analytics
// via text-to-SQL (Roadmap E3: HMIS, National Hospital Directory, NFHS, CGHS are
// structured operational data — served through SQL, NOT the vector index).
//
//   node ai_vaidya/rag/structured/load_csv.js <file.csv> [table_name]
//
// Tables are created under the `aikosh_` prefix (all columns TEXT for robust
// ingest; cast in queries). Idempotent per table (drops+recreates).
// Requires DATABASE_URL (the pgvector/Postgres service also serves as this DB).

require('../../config/load_env');
const fs = require('fs');
const path = require('path');

// ─── Minimal RFC-4180-ish CSV parser (quoted fields, embedded commas/newlines) ─
function parseCSV(text) {
  const rows = [];
  let row = [], field = '', inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i], next = text[i + 1];
    if (inQuotes) {
      if (c === '"' && next === '"') { field += '"'; i++; }
      else if (c === '"') inQuotes = false;
      else field += c;
    } else if (c === '"') inQuotes = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\r') { /* skip */ }
    else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else field += c;
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  return rows.filter(r => r.some(c => c && c.trim() !== ''));
}

function sanitize(name) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'col';
}

function tableNameFrom(file, explicit) {
  // Always keep the aikosh_ prefix — text-to-SQL is scoped to aikosh_* tables.
  const base = explicit ? sanitize(explicit) : sanitize(path.basename(file).replace(/\.[^.]+$/, ''));
  return base.startsWith('aikosh_') ? base : `aikosh_${base}`;
}

async function loadCsv(file, explicitTable) {
  const { Client } = require('pg');
  const raw = fs.readFileSync(file, 'utf8');
  const rows = parseCSV(raw);
  if (rows.length < 2) throw new Error('CSV has no data rows');

  const header = rows[0].map((h, i) => sanitize(h) || `col_${i}`);
  // De-duplicate column names.
  const seen = {};
  const cols = header.map(h => { seen[h] = (seen[h] || 0) + 1; return seen[h] > 1 ? `${h}_${seen[h]}` : h; });
  const table = tableNameFrom(file, explicitTable);

  // AIKosh tables live in the `aikosh` schema (Phase 2); unqualified names resolve there.
  const client = new Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000, options: '-c search_path=aikosh' });
  await client.connect();
  try {
    await client.query(`DROP TABLE IF EXISTS ${table}`);
    await client.query(`CREATE TABLE ${table} (${cols.map(c => `"${c}" TEXT`).join(', ')})`);

    const dataRows = rows.slice(1).filter(r => r.length === cols.length);
    const CHUNK = 500;
    for (let i = 0; i < dataRows.length; i += CHUNK) {
      const batch = dataRows.slice(i, i + CHUNK);
      const values = [];
      const placeholders = batch.map((r, ri) => {
        const base = ri * cols.length;
        r.forEach(v => values.push(v));
        return `(${cols.map((_, ci) => `$${base + ci + 1}`).join(', ')})`;
      });
      await client.query(
        `INSERT INTO ${table} (${cols.map(c => `"${c}"`).join(', ')}) VALUES ${placeholders.join(', ')}`,
        values
      );
    }
    // Register the table + column list for text-to-SQL discovery.
    await client.query(`CREATE TABLE IF NOT EXISTS aikosh_catalog (
      table_name TEXT PRIMARY KEY, columns TEXT, source_file TEXT, loaded_at TIMESTAMPTZ DEFAULT now(), row_count INT)`);
    await client.query(
      `INSERT INTO aikosh_catalog (table_name, columns, source_file, row_count) VALUES ($1,$2,$3,$4)
       ON CONFLICT (table_name) DO UPDATE SET columns=EXCLUDED.columns, source_file=EXCLUDED.source_file,
         loaded_at=now(), row_count=EXCLUDED.row_count`,
      [table, cols.join(', '), path.basename(file), dataRows.length]
    );
    console.log(`[load_csv] Loaded ${dataRows.length} rows into ${table} (${cols.length} cols).`);
    return { table, columns: cols, rows: dataRows.length };
  } finally {
    await client.end();
  }
}

if (require.main === module) {
  const [file, table] = process.argv.slice(2);
  if (!file) { console.error('usage: node load_csv.js <file.csv> [table]'); process.exit(2); }
  loadCsv(file, table).then(() => process.exit(0)).catch(e => { console.error('[load_csv]', e.message); process.exit(1); });
}

module.exports = { loadCsv, parseCSV, tableNameFrom };
