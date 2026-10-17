// AI-Vaidya — structured/text_to_sql.js | MediVault Platform
// ============================================================
// Text-to-SQL over the loaded AIKosh structured tables (Roadmap E3 / A6). Turns
// an admin/hospital natural-language question into a READ-ONLY SQL query, runs it,
// and returns rows. This is how HMIS / hospital-directory / NFHS data is served —
// SQL, not vector search.
//
// SAFETY (brief Phase 11.4, B-15): the model's SQL runs only through sql_guard.js — parsed by
// the real PostgreSQL parser, `aikosh_*` relations only, allow-listed nodes and functions,
// aggregate-only with count(*) and small cells suppressed, at most 100 rows — as mv_ai_ro
// (AIKOSH_DATABASE_URL: SELECT on schema aikosh only) in a READ ONLY transaction with a 3 s
// statement timeout. The question is de-identified before the model sees it.

const { callLLM } = require('../../core/llm_client');
const { createDeidentifier } = require('../../core/deidentify');
const { runGuarded, MIN_CELL } = require('./sql_guard');

const dbUrl = () => process.env.AIKOSH_DATABASE_URL;

/** Discover the loaded aikosh_ tables + their columns (our own query, as mv_ai_ro). */
async function getSchemas() {
  if (!dbUrl()) throw new Error('analytics database is not configured (AIKOSH_DATABASE_URL)');
  const { Client } = require('pg');
  const c = new Client({ connectionString: dbUrl(), connectionTimeoutMillis: 5000 });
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

/**
 * Answer an NL question over the structured tables.
 * @returns {Promise<{ sql, rows, columns, table_scope, suppressed, min_cell }>}
 */
async function answer(question, { maxRows = 100 } = {}) {
  const schemas = await getSchemas();
  if (schemas.length === 0) throw new Error('no aikosh_ tables loaded — run load_csv.js first');

  const schemaText = schemas.map(s => `TABLE ${s.table_name} (${s.cols})`).join('\n');
  const systemPrompt =
    'You translate a question into ONE read-only PostgreSQL SELECT over the given tables. ' +
    'Answer with aggregates only: group the rows and ALWAYS include count(*) AS n in the select list; ' +
    'use only count, sum, avg, round, coalesce, nullif, lower, upper, trim, length, abs, ceil, floor; ' +
    'no min/max, no subqueries over other tables, no WITH, no SELECT *. ' +
    'All columns are TEXT — cast with ::numeric or ::int when comparing/aggregating numbers. ' +
    'Use ILIKE for text matching. Return ONLY the SQL, no prose, no code fences, no semicolon.';
  const userMessage = `Tables:\n${schemaText}\n\nQuestion: ${createDeidentifier().redact(question)}\n\nSQL:`;

  const { text } = await callLLM({ systemPrompt, userMessage, maxTokens: 250, temperature: 0 });
  const sql = (text || '').replace(/```sql|```/gi, '').trim();
  const res = await runGuarded(sql, dbUrl());
  return {
    sql: res.sql,
    columns: res.columns,
    rows: res.rows.slice(0, maxRows),
    suppressed: res.suppressed,
    min_cell: MIN_CELL,
    table_scope: schemas.map(s => s.table_name),
  };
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

module.exports = { answer, getSchemas };
