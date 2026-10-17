// @ts-check
// AI-Vaidya — structured/sql_guard.js | MediVault Platform
// ==========================================================
// The text-to-SQL guard (brief Phase 11.4, B-15). A model-written query runs only if the
// real PostgreSQL parser (libpg-query, the server's own grammar) shows it is exactly one
// plain SELECT that
//   • reads only `aikosh_*` relations (schema `aikosh` or none) — no CTEs, no functions in
//     FROM, no system catalogues, no other schema;
//   • is built only from an allow-listed set of node types and functions (nothing that
//     reads the server's state, sleeps, or reaches files);
//   • is aggregate-only: the outer SELECT carries count(*), so every returned row can be
//     checked against the minimum cell count; min / max / string_agg … are refused because
//     they return one row's value;
//   • has at most MAX_ROWS rows (a LIMIT is added when there is none).
// It then runs as mv_ai_ro (SELECT on schema aikosh only, read-only, statement_timeout 3 s)
// inside BEGIN READ ONLY; rows describing fewer than MIN_CELL records are suppressed.

const { loadModule, parseSync } = require('libpg-query');

const MAX_ROWS = 100;
const MIN_CELL = 5;
const RELATION = /^aikosh_[a-z0-9_]+$/;

/** Node types a guarded query may contain; anything else is refused. */
const ALLOWED_NODES = new Set([
  'SelectStmt',
  'ResTarget',
  'ColumnRef',
  'String',
  'A_Const',
  'Integer',
  'Float',
  'Boolean',
  'A_Expr',
  'BoolExpr',
  'NullTest',
  'FuncCall',
  'TypeCast',
  'TypeName',
  'RangeVar',
  'Alias',
  'SortBy',
  'CaseExpr',
  'CaseWhen',
  'CoalesceExpr',
  'SubLink',
  'RangeSubselect',
  'JoinExpr',
  'List',
]);

/** Functions a guarded query may call (lower-case, unqualified or pg_catalog-qualified). */
const AGGREGATES = new Set(['count', 'sum', 'avg']);
const SCALARS = new Set([
  'round',
  'coalesce',
  'nullif',
  'lower',
  'upper',
  'trim',
  'btrim',
  'length',
  'abs',
  'ceil',
  'floor',
  'greatest',
  'least',
]);
/** Type names a cast may use. */
const TYPES = new Set(['numeric', 'int', 'int4', 'int8', 'integer', 'bigint', 'float8', 'float4', 'real', 'text', 'varchar', 'bool', 'boolean', 'date']);

class SqlRejected extends Error {
  /** @param {string} reason */
  constructor(reason) {
    super(reason);
    this.name = 'SqlRejected';
  }
}

let ready = /** @type {Promise<void> | null} */ (null);
/** The parser is WebAssembly: load it once before the first check. */
const loaded = () => (ready ??= loadModule());

/** @param {any} list @returns {string[]} */
const names = (list) => (Array.isArray(list) ? list.map((n) => n?.String?.sval).filter((s) => typeof s === 'string') : []);

/**
 * Walks every node, enforcing the allow-lists.
 * @param {unknown} node
 * @param {{ aggregates: number }} seen
 */
function walk(node, seen) {
  if (Array.isArray(node)) {
    for (const n of node) walk(n, seen);
    return;
  }
  if (!node || typeof node !== 'object') return;
  for (const [type, body] of Object.entries(node)) {
    // Plain fields (location, op, kind, boolop …) are not nodes.
    if (!/^[A-Z]/.test(type)) {
      walk(body, seen);
      continue;
    }
    if (!ALLOWED_NODES.has(type)) throw new SqlRejected(`${type} is not allowed`);
    const b = /** @type {Record<string, any>} */ (body);
    if (type === 'SelectStmt') {
      if (b.withClause) throw new SqlRejected('WITH (common table expressions) is not allowed');
      if (b.intoClause) throw new SqlRejected('SELECT INTO is not allowed');
      if (b.lockingClause) throw new SqlRejected('row locks are not allowed');
      if (b.op && b.op !== 'SETOP_NONE') throw new SqlRejected('UNION / INTERSECT / EXCEPT are not allowed');
      if (b.valuesLists) throw new SqlRejected('VALUES lists are not allowed');
    }
    if (type === 'RangeVar') {
      if (b.catalogname || (b.schemaname && b.schemaname !== 'aikosh'))
        throw new SqlRejected(`relation outside the aikosh schema: ${b.schemaname}.${b.relname}`);
      if (!RELATION.test(String(b.relname ?? ''))) throw new SqlRejected(`relation not allowed: ${b.relname}`);
    }
    if (type === 'ColumnRef' && Array.isArray(b.fields) && b.fields.some((f) => f && 'A_Star' in f))
      throw new SqlRejected('SELECT * is not allowed: name the columns and aggregate them');
    if (type === 'FuncCall') {
      const fn = names(b.funcname);
      const name = (fn[fn.length - 1] ?? '').toLowerCase();
      if (fn.length > 2 || (fn.length === 2 && fn[0] !== 'pg_catalog'))
        throw new SqlRejected(`function not allowed: ${fn.join('.')}`);
      if (b.over) throw new SqlRejected('window functions are not allowed');
      if (AGGREGATES.has(name)) seen.aggregates += 1;
      else if (!SCALARS.has(name)) throw new SqlRejected(`function not allowed: ${name}`);
    }
    if (type === 'TypeCast') {
      const tn = names(b.typeName?.TypeName?.names ?? b.typeName?.names);
      const t = (tn[tn.length - 1] ?? '').toLowerCase();
      if (!TYPES.has(t)) throw new SqlRejected(`cast to ${t || 'an unknown type'} is not allowed`);
    }
    walk(b, seen);
  }
}

/** Whether a target is count(*) (the cell count every row is checked against). */
const isCountStar = (/** @type {any} */ t) => {
  const f = t?.ResTarget?.val?.FuncCall;
  return !!f && names(f.funcname).pop()?.toLowerCase() === 'count' && f.agg_star === true;
};

/**
 * Checks a model-written query. Returns the SQL to run and the name of the count column.
 * @param {string} sql
 * @returns {Promise<{ sql: string, countColumn: string }>}
 */
async function guard(sql) {
  await loaded();
  const text = String(sql ?? '').trim().replace(/;\s*$/, '');
  if (!text) throw new SqlRejected('empty query');
  if (text.length > 4000) throw new SqlRejected('query too long');
  /** @type {any} */
  let tree;
  try {
    tree = parseSync(text);
  } catch {
    throw new SqlRejected('not valid SQL');
  }
  const stmts = tree?.stmts ?? [];
  if (stmts.length !== 1) throw new SqlRejected('exactly one statement is allowed');
  const select = stmts[0]?.stmt?.SelectStmt;
  if (!select) throw new SqlRejected('only SELECT queries are allowed');
  const seen = { aggregates: 0 };
  walk(stmts[0].stmt, seen);
  if (!select.fromClause?.length) throw new SqlRejected('the query must read an aikosh_ table');

  // Aggregate-only, with a count(*) to hold every row to the minimum cell count.
  const counts = (select.targetList ?? []).filter(isCountStar);
  if (!counts.length) throw new SqlRejected('aggregate questions only: the query must include count(*)');
  const countColumn = counts[0].ResTarget.name ?? 'count';

  const limit = select.limitCount?.A_Const?.ival?.ival;
  if (select.limitCount && !(Number.isInteger(limit) && limit > 0 && limit <= MAX_ROWS))
    throw new SqlRejected(`LIMIT must be a number up to ${MAX_ROWS}`);
  // A newline first: a trailing `--` comment cannot swallow the added LIMIT.
  return { sql: select.limitCount ? text : `${text}\nLIMIT ${MAX_ROWS}`, countColumn };
}

/**
 * Rows that describe fewer than MIN_CELL records are withheld (small-cell suppression).
 * @param {Array<Record<string, unknown>>} rows
 * @param {string} countColumn
 */
function suppressSmallCells(rows, countColumn) {
  const kept = rows.filter((r) => Number(r[countColumn]) >= MIN_CELL);
  return { rows: kept, suppressed: rows.length - kept.length };
}

/**
 * Runs a guarded query as mv_ai_ro inside a READ ONLY transaction (3 s statement timeout).
 * @param {string} sql
 * @param {string | undefined} connectionString  mv_ai_ro's URL (AIKOSH_DATABASE_URL)
 */
async function runGuarded(sql, connectionString) {
  if (!connectionString) throw new SqlRejected('analytics database is not configured');
  const checked = await guard(sql);
  const { Client } = /** @type {any} */ (require('pg'));
  const c = new Client({ connectionString, connectionTimeoutMillis: 5000, options: '-c search_path=aikosh' });
  await c.connect();
  try {
    await c.query('BEGIN READ ONLY');
    await c.query("SET LOCAL statement_timeout = '3s'");
    const res = await c.query(checked.sql);
    await c.query('COMMIT');
    const { rows, suppressed } = suppressSmallCells(res.rows, checked.countColumn);
    return { sql: checked.sql, columns: res.fields.map((/** @type {{ name: string }} */ f) => f.name), rows, suppressed };
  } catch (err) {
    await c.query('ROLLBACK').catch((/** @type {any} */ e) => console.warn('[sql_guard] rollback failed:', e?.code || e?.name));
    throw err;
  } finally {
    await c.end();
  }
}

module.exports = { guard, runGuarded, suppressSmallCells, SqlRejected, MIN_CELL, MAX_ROWS };
