// @ts-check
// AI-Vaidya — server.js | MediVault Platform
// ===========================================
// The AI service (brief Phase 11.1). It listens on the internal network only and answers
// nothing without the API's signed internal token (api/internal_token.js): no browser
// session, no cookies, no shared secret header. The API decides who is asking, their tier,
// the patient scope and consent, and writes the audit row from what this service reports.

// The .env file is read only when the service is started; tests import createApp without it.
if (require.main === module) require('./config/load_env');
const express = require('express');
const { verifyInternalToken, verifierFrom, ReplayGuard, TokenError } = require('./api/internal_token');
const { handleQuery, RequestError } = require('./api/query_handler');

const ANALYTICS_ROLES = ['hospital_admin', 'platform_admin', 'super_admin'];
const STATS_ROLES = ['platform_admin', 'super_admin'];
const ANALYTICS_DISCLAIMER = 'Aggregate operational data from AIKosh public datasets. No patient information.';

/** @typedef {import('./api/types').Claims} Claims */
/** @typedef {import('express').Request & { claims?: Claims, rawBody?: string }} SignedRequest */

/** @param {string} question */
async function answerAnalytics(question) {
  const { runWithLlmTrace } = require('./core/llm_client');
  const { summariseUsage } = require('./config/price_table');
  const { createDeidentifier } = require('./core/deidentify');
  /** @type {Array<{ model: string, inputTokens: number, outputTokens: number }>} */
  const usageLog = [];
  const result = await runWithLlmTrace(() => runAnalytics(question), { usage: usageLog });
  // ai_audit: the hash of the de-identified question the model sees (11.10), and the tokens
  // the models used, for the daily caps (11.12).
  const { inputTokens, outputTokens, costUsd } = summariseUsage(usageLog);
  const promptHash = require('node:crypto').createHash('sha256').update(createDeidentifier().redact(question)).digest('hex');
  return { ...result, audit: { promptHash, inputTokens, outputTokens, costUsd } };
}

/** @param {string} question */
async function runAnalytics(question) {
  const { answer } = require('./rag/structured/text_to_sql');
  const { callLLM } = require('./core/llm_client');
  try {
    const result = await answer(question, { maxRows: 100 });
    let summary = null;
    try {
      const { text } = await callLLM({
        systemPrompt:
          'You summarise query results for a hospital administrator in 1–3 sentences. State the numbers plainly. No preamble.',
        userMessage: `Question: ${question}\nColumns: ${result.columns.join(', ')}\nRows: ${JSON.stringify(result.rows.slice(0, 20))}\n\nSummary:`,
        maxTokens: 180,
        temperature: 0.2,
      });
      summary = (text || '').trim() || null;
    } catch {
      summary = null; // the rows still answer the question
    }
    const note = result.suppressed
      ? ` ${result.suppressed} group(s) describing fewer than ${result.min_cell} records are not shown.`
      : '';
    return { answer: `${summary || ANALYTICS_DISCLAIMER}${note}`, sql: result.sql, rows: result.rows, suppressed: result.suppressed };
  } catch (err) {
    const msg = String(/** @type {Error} */ (err)?.message || err);
    if (/no aikosh_ tables/i.test(msg))
      return { answer: 'No AIKosh datasets are loaded yet.', sql: null, rows: [], suppressed: 0, error: true };
    return { answer: `That question could not be answered from the datasets: ${msg}`, sql: null, rows: [], suppressed: 0, error: true };
  }
}

/** The model chain as found at start (D-2): which tiers answer, which are decommissioned. */
let modelProbe = /** @type {null | { at: string, ok: boolean, results: unknown[], config: string[] }} */ (null);

/**
 * Boot-time availability probe (D-2): a decommissioned model is otherwise invisible — the
 * chain silently falls through. Each configured tier is called once; a 404 marks the model
 * gone, so traffic skips it at once. Opt out with AIVAIDYA_PREFLIGHT=false.
 */
async function probeModels() {
  const { preflightModels, validateConfig } = require('./core/llm_client');
  const config = validateConfig();
  for (const p of config) (p.startsWith('FATAL') ? console.error : console.warn)(`[ai-vaidya] config: ${p}`);
  const r = await preflightModels();
  modelProbe = { at: new Date().toISOString(), ok: r.ok, results: r.results, config };
  return modelProbe;
}

function stats() {
  const telemetry = require('./core/telemetry');
  return { ok: true, generated_at: new Date().toISOString(), stats: telemetry.getStats(), models: modelProbe };
}

/**
 * @param {object} [opts]
 * @param {string} [opts.verifyKey]  the API's Ed25519 public key (base64); default AI_SERVICE_VERIFY_KEY
 * @param {(claims: Claims, body: any) => Promise<unknown>} [opts.query]  the query pipeline (tests substitute it)
 * @param {(question: string) => Promise<unknown>} [opts.analytics]
 */
function createApp({
  verifyKey = process.env.AI_SERVICE_VERIFY_KEY,
  query = handleQuery,
  analytics = answerAnalytics,
} = {}) {
  const key = verifierFrom(verifyKey); // refuses to start without the key
  const guard = new ReplayGuard();
  const app = express();
  app.disable('x-powered-by');
  app.use(
    express.json({
      limit: '15mb',
      verify: (req, _res, buf) => {
        /** @type {any} */ (req).rawBody = buf.toString('utf8');
      },
    }),
  );

  app.get('/health', (_req, res) => res.json({ status: 'ok' }));

  /**
   * @param {string[]} [roles]
   * @returns {import('express').RequestHandler}
   */
  const signed = (roles) => (req, res, next) => {
    const r = /** @type {SignedRequest} */ (req);
    const header = req.get('authorization') || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    try {
      r.claims = verifyInternalToken(token, key, r.rawBody || '', guard);
    } catch (err) {
      const code = err instanceof TokenError ? err.code : 'UNAUTHENTICATED';
      return res.status(401).json({ error: { code, message: 'Not accepted' } });
    }
    if (roles && !roles.includes(r.claims.role))
      return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Not for this role' } });
    return next();
  };

  app.post('/v1/query', signed(), async (req, res) => {
    try {
      return res.json(await query(/** @type {Claims} */ (/** @type {SignedRequest} */ (req).claims), req.body));
    } catch (err) {
      if (err instanceof RequestError)
        return res.status(err.status).json({ error: { code: err.code, message: err.message } });
      console.error('[ai-vaidya] query failed:', /** @type {Error} */ (err)?.name || 'Error');
      return res.status(500).json({ error: { code: 'INTERNAL', message: 'The assistant failed' } });
    }
  });

  app.post('/v1/analytics', signed(ANALYTICS_ROLES), async (req, res) => {
    const question = typeof req.body?.question === 'string' ? req.body.question.trim() : '';
    if (!question) return res.status(400).json({ error: { code: 'EMPTY_QUESTION', message: 'question is required' } });
    return res.json(await analytics(question));
  });

  app.get('/v1/stats', signed(STATS_ROLES), (_req, res) => res.json(stats()));

  app.use((_req, res) => res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Not found' } }));
  // Malformed JSON and oversized bodies from express.json.
  app.use(/** @type {import('express').ErrorRequestHandler} */ ((err, _req, res, _next) => {
    const status = err.status && err.status < 500 ? err.status : 500;
    return res.status(status).json({ error: { code: status === 413 ? 'TOO_LARGE' : 'BAD_REQUEST', message: 'Rejected' } });
  }));
  return app;
}

if (require.main === module) {
  const port = Number(process.env.AI_PORT || 8010);
  const host = process.env.AI_HOST || '0.0.0.0';
  // Retrieval's files are read (asynchronously) before the first request is accepted (AI-12).
  require('./rag/preload')
    .preloadRag()
    .then((/** @type {{ chunks: number | null }} */ { chunks }) => {
      if (chunks !== null) console.log(`[ai-vaidya] knowledge store: ${chunks} chunks, searched in a worker thread`);
      createApp().listen(port, host, () => console.log(`[ai-vaidya] listening on ${host}:${port}`));
    })
    .catch((/** @type {Error} */ err) => {
      // Without a preload, retrieval reports itself unavailable; the service still answers.
      console.error('[ai-vaidya] preload failed:', err?.name || 'Error');
      createApp().listen(port, host, () => console.log(`[ai-vaidya] listening on ${host}:${port}`));
    });
  if (process.env.AIVAIDYA_PREFLIGHT !== 'false')
    probeModels().catch((err) => console.error('[ai-vaidya] model probe failed:', err?.name || 'Error'));
}

module.exports = { createApp, probeModels };
