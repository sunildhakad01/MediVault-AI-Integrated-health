// AI-Vaidya — pgvector_store.js | MediVault Platform
// =====================================================
// Optional pgvector-backed vector store (Roadmap A5 — "strongly recommended
// next step": one less system to operate, transactional consistency with your
// metadata, native SQL metadata filtering).
//
// Self-contained hybrid search: dense (pgvector cosine `<=>`) + sparse (Postgres
// full-text `ts_rank`), fused with RRF, honouring the SAME audience/PHI filters
// as the JSON store (Roadmap A12). Activated only when VECTOR_DB_TYPE=pgvector;
// otherwise the in-memory JSON store remains the default.
//
// Setup / migration:
//   node ai_vaidya/rag/stores/pgvector_migrate.js   # creates schema + copies store.json
//
// NOTE: requires a running Postgres with the `vector` extension. Guarded so a
// missing/unreachable DB never affects the default (JSON) retrieval path.

let _pool = null;
let _pg = null;

function getPool() {
  if (_pool) return _pool;
  _pg = require('pg'); // lazy — only loaded when pgvector is actually selected
  _pool = new _pg.Pool({
    connectionString: process.env.DATABASE_URL,
    max: Number(process.env.AIVAIDYA_PG_POOL || 5),
    connectionTimeoutMillis: 5000,
  });
  return _pool;
}

const TABLE = 'ai_vaidya_chunks';

/**
 * Create the extension, table, and indexes. Idempotent.
 * @param {number} dim - embedding dimensionality (e.g. 3072 for gemini, 384 local)
 */
async function init(dim) {
  const pool = getPool();
  await pool.query('CREATE EXTENSION IF NOT EXISTS vector');
  await pool.query(`
    CREATE TABLE IF NOT EXISTS ${TABLE} (
      id           TEXT PRIMARY KEY,
      content      TEXT NOT NULL,
      embed_text   TEXT,
      embedding    vector(${dim}),
      source       TEXT,
      audience     TEXT,
      doc_type     TEXT,
      patient_id   TEXT,
      concepts     TEXT[],
      metadata     JSONB,
      tsv          tsvector GENERATED ALWAYS AS (to_tsvector('english', coalesce(embed_text, content))) STORED
    )`);
  // Indexes only speed up search: without them (e.g. pgvector < 0.5 has no HNSW) queries still work.
  const indexWarning = (e) => console.warn('[pgvector] index not created:', e.message);
  // HNSW index for fast ANN cosine search (pgvector >= 0.5).
  await pool.query(`CREATE INDEX IF NOT EXISTS ${TABLE}_emb_idx ON ${TABLE} USING hnsw (embedding vector_cosine_ops)`).catch(indexWarning);
  await pool.query(`CREATE INDEX IF NOT EXISTS ${TABLE}_tsv_idx ON ${TABLE} USING gin (tsv)`).catch(indexWarning);
  await pool.query(`CREATE INDEX IF NOT EXISTS ${TABLE}_aud_idx ON ${TABLE} (audience)`).catch(indexWarning);
}

/** Insert/upsert documents (each: { id, content, embed_text, embedding, metadata }). */
async function addDocuments(docs) {
  const pool = getPool();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const d of docs) {
      const m = d.metadata || {};
      await client.query(
        `INSERT INTO ${TABLE} (id, content, embed_text, embedding, source, audience, doc_type, patient_id, concepts, metadata)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         ON CONFLICT (id) DO UPDATE SET content=EXCLUDED.content, embed_text=EXCLUDED.embed_text,
           embedding=EXCLUDED.embedding, metadata=EXCLUDED.metadata`,
        [
          d.id, d.content, d.embed_text || d.content,
          toVectorLiteral(d.embedding),
          m.source || null, m.audience || 'both', m.doc_type || null, m.patient_id || null,
          Array.isArray(m.concepts) ? m.concepts : [],
          JSON.stringify(m),
        ]
      );
    }
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}

function toVectorLiteral(arr) {
  return `[${arr.join(',')}]`;
}

// Build the shared WHERE clause for audience/PHI/doc_type filters (A12).
function buildFilter(filter = {}, params) {
  const clauses = [];
  if (Array.isArray(filter.audiences) && filter.audiences.length) {
    params.push(filter.audiences);
    clauses.push(`(audience = ANY($${params.length}) OR audience IS NULL)`);
  }
  if (filter.patient_id) {
    params.push(filter.patient_id);
    clauses.push(`(patient_id IS NULL OR patient_id = $${params.length})`);
  } else {
    clauses.push(`patient_id IS NULL`); // fail-closed: no PHI without patient scope
  }
  if (filter.doc_type) {
    params.push(filter.doc_type);
    clauses.push(`(doc_type IS NULL OR doc_type = $${params.length})`);
  }
  return clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
}

/** Dense (cosine) retrieval via pgvector. */
async function denseSearch(queryEmbedding, topK, filter) {
  const params = [toVectorLiteral(queryEmbedding)];
  const where = buildFilter(filter, params);
  params.push(topK);
  const sql = `SELECT id, content, metadata, 1 - (embedding <=> $1) AS score
               FROM ${TABLE} ${where}
               ORDER BY embedding <=> $1 LIMIT $${params.length}`;
  const { rows } = await getPool().query(sql, params);
  return rows.map(r => ({ id: r.id, content: r.content, metadata: r.metadata, score: Number(r.score) }));
}

/** Sparse (full-text) retrieval via ts_rank. */
async function sparseSearch(queryText, topK, filter) {
  const params = [queryText];
  const where = buildFilter(filter, params);
  params.push(topK);
  const tsCond = where ? `${where} AND tsv @@ websearch_to_tsquery('english', $1)`
                       : `WHERE tsv @@ websearch_to_tsquery('english', $1)`;
  const sql = `SELECT id, content, metadata, ts_rank(tsv, websearch_to_tsquery('english', $1)) AS score
               FROM ${TABLE} ${tsCond}
               ORDER BY score DESC LIMIT $${params.length}`;
  const { rows } = await getPool().query(sql, params);
  return rows.map(r => ({ id: r.id, content: r.content, metadata: r.metadata, score: Number(r.score) }));
}

/** Hybrid dense+sparse with RRF — mirrors the JSON retriever's contract. */
async function hybridSearch(queryEmbedding, queryText, topK = 20, weights = { dense: 0.6, sparse: 0.4 }, filter = {}) {
  const { reciprocalRankFusion } = require('../retriever'); // lazy: avoids require cycle
  const [dense, sparse] = await Promise.all([
    denseSearch(queryEmbedding, topK * 2, filter).catch(() => []),
    sparseSearch(queryText, topK * 2, filter).catch(() => []),
  ]);
  const fused = reciprocalRankFusion([
    { results: dense, weight: weights.dense },
    { results: sparse, weight: weights.sparse },
  ]);
  return fused.slice(0, topK);
}

async function count() {
  const { rows } = await getPool().query(`SELECT COUNT(*)::int AS n FROM ${TABLE}`);
  return rows[0].n;
}

async function clear({ keepPatientRecords = true } = {}) {
  const sql = keepPatientRecords
    ? `DELETE FROM ${TABLE} WHERE doc_type IS DISTINCT FROM 'patient_record'`
    : `DELETE FROM ${TABLE}`;
  await getPool().query(sql);
}

async function deleteByPatient(patientId) {
  await getPool().query(`DELETE FROM ${TABLE} WHERE patient_id = $1`, [patientId]);
}

/** True when pgvector is selected AND the DB is reachable. */
async function isAvailable() {
  if ((process.env.VECTOR_DB_TYPE || '').toLowerCase() !== 'pgvector') return false;
  try {
    await getPool().query('SELECT 1');
    return true;
  } catch {
    return false;
  }
}

module.exports = {
  init, addDocuments, denseSearch, sparseSearch, hybridSearch,
  count, clear, deleteByPatient, isAvailable, TABLE,
};
