// AI-Vaidya — structured/text_to_sql.js | MediVault Platform
// ============================================================
// Text-to-SQL over the loaded AIKosh structured tables (Roadmap E3 / A6). Turns
// an admin/hospital natural-language question into a READ-ONLY SQL query, runs it,
// and returns rows. This is how HMIS / hospital-directory / NFHS data is served —
// SQL, not vector search.
//
// SAFETY (non-negotiable):
//   • SELECT-only. Any INSERT/UPDATE/DELETE/DDL/multi-statement is rejected.
//   • Scoped to `aikosh_*` tables only (no access to app/PHI tables).
//   • A LIMIT is always enforced.
//   • Intended for admin/hospital portals — aggregate/operational data only,
//     never patient PHI (the AIKosh tables contain none).

const { callLLM } = require('../../core/llm_client');

let _pg = null;
function client() {
  if (!_pg) _pg = require('pg');
  // Only the `aikosh` schema is on the search path (Phase 2); Phase 11 switches to the mv_ai_ro role.
  return new _pg.Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000, options: '-c search_path=aikosh' });
}

const FORBIDDEN = /\b(insert|update|delete|drop|alter|create|truncate|grant|revoke|copy|merge|call|do|vacuum)\b/i;

/** Discover the loaded aikosh_ tables + their columns. */
async function getSchemas() {
  const c = client();
  await c.connect();
  try {
    const { rows } = await c.query(
      `SELECT table_name, string_agg(column_name, ', ' ORDER BY ordinal_position) AS cols
         FROM information_schema.columns
        WHERE table_schema='aikosh' AND table_name LIKE 'aikosh_%' AND table_name <> 'aikosh_catalog'
        GROUP BY table_name`
    );
    return rows;
  } finally { await c.end(); }
}

function validateSelect(sql) {
  const s = sql.trim().replace(/;+\s*$/, '');
  if (!/^select\b/i.test(s)) throw new Error('only SELECT queries are allowed');
  if (s.includes(';')) throw new Error('multiple statements are not allowed');
  if (FORBIDDEN.test(s)) throw new Error('forbidden keyword in query');
  // Enforce a LIMIT.
  return /\blimit\b/i.test(s) ? s : `${s} LIMIT 100`;
}

/**
 * Answer an NL question over the structured tables.
 * @returns {Promise<{ sql, rows, columns, table_scope }>}
 */
async function answer(question, { maxRows = 100 } = {}) {
  const schemas = await getSchemas();
  if (schemas.length === 0) throw new Error('no aikosh_ tables loaded — run load_csv.js first');

  const schemaText = schemas.map(s => `TABLE ${s.table_name} (${s.cols})`).join('\n');
  const systemPrompt =
    'You translate a question into ONE read-only PostgreSQL SELECT over the given tables. ' +
    'All columns are TEXT — cast with ::numeric or ::int when comparing/aggregating numbers. ' +
    'Use ILIKE for text matching. Return ONLY the SQL, no prose, no code fences, no semicolon.';
  const userMessage = `Tables:\n${schemaText}\n\nQuestion: ${question}\n\nSQL:`;

  const { text } = await callLLM({ systemPrompt, userMessage, maxTokens: 250, temperature: 0 });
  let sql = (text || '').replace(/```sql|```/gi, '').trim();
  sql = validateSelect(sql);

  const c = client();
  await c.connect();
  try {
    const res = await c.query(sql);
    return {
      sql,
      columns: res.fields.map(f => f.name),
      rows: res.rows.slice(0, maxRows),
      table_scope: schemas.map(s => s.table_name),
    };
  } finally { await c.end(); }
}

if (require.main === module) {
  require('../../config/load_env');
  const q = process.argv.slice(2).join(' ');
  if (!q) { console.error('usage: node text_to_sql.js "<question>"'); process.exit(2); }
  answer(q).then(r => {
    console.log('SQL:', r.sql);
    console.log('rows:', r.rows.length);
    console.table(r.rows.slice(0, 10));
  }).catch(e => { console.error('[text_to_sql]', e.message); process.exit(1); });
}

module.exports = { answer, getSchemas, validateSelect };
