// AI-Vaidya - llm_client.js | MediVault Platform
// ================================================
// Shared LLM client with an env-driven fallback chain (D-2):
//   1. primary    - pinned explicit Gemini version
//   2. secondary  - Gemini alias, so a decommissioned pin is survivable
//   3. tertiary   - Groq, a different provider entirely
//   (4. degraded  - retrieval-only; owned by orchestrator.js, not this module)
//
// All agents should import `callLLM` from here instead of calling a provider
// directly. This centralises retry, failover, circuit-breaking and model-version
// tracking.
//
// Why the chain is configured rather than hardcoded: the previous hardcoded
// chain pointed at gemini-2.0-flash, llama-3.3-70b-versatile and
// llama-3.1-8b-instant. By 2026-08-19 ALL THREE had been decommissioned and
// returned 404 on every call. Nothing detected it because a 404 looks like any
// other failure and the breaker only tripped on 429, so every request paid three
// round-trips into dead providers before failing. See preflightModels().

const { AsyncLocalStorage } = require('node:async_hooks');

// Provider endpoints. The base URLs are operator settings so a load test can point the
// service at a local stub (Gate 11 AI burst) and never spend provider quota.
const GEMINI_API_URL = `${process.env.AIVAIDYA_GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com'}/v1beta/models`;

// ── Per-request generation attribution ───────────────────────────────────────
// The trace must record which model actually answered, how deep the failover
// went, and what each tier said when it failed (D-2.3). Agents call callLLM()
// and keep only `.text`, so the metadata would be lost -- and threading a return
// value back through six agents would churn every signature. AsyncLocalStorage
// gives correct per-request attribution instead, which a module-level "last
// call" variable would not: concurrent requests would overwrite each other.
const _llmTrace = new AsyncLocalStorage();

/**
 * Run `fn` with a fresh generation-trace context. `deadlineAt` (epoch ms, Phase 11.12): no
 * provider call starts after it and every call's timeout is cut to the time left. `usage`: the
 * caller's own log of provider token counts, readable even if `fn` is abandoned at a timeout.
 * @template T
 * @param {() => Promise<T>} fn
 * @param {{ deadlineAt?: number | null, usage?: Array<{ model: string, inputTokens: number, outputTokens: number }> }} [opts]
 * @returns {Promise<T>}
 */
function runWithLlmTrace(fn, { deadlineAt = null, usage = [] } = {}) {
  return _llmTrace.run({ calls: [], usage, deadlineAt }, fn);
}

/** Generation calls recorded during the current request. */
function getLlmTrace() {
  return _llmTrace.getStore()?.calls || [];
}

/** Token usage reported by the providers during the current request (AI-10). */
function getLlmUsage() {
  return _llmTrace.getStore()?.usage || [];
}

/** Records one provider response's token counts against the current request. */
function recordUsage(model, inputTokens, outputTokens) {
  const store = _llmTrace.getStore();
  if (!store) return;
  const n = (v) => (Number.isFinite(v) && v > 0 ? Math.round(v) : 0);
  store.usage.push({ model, inputTokens: n(inputTokens), outputTokens: n(outputTokens) });
}

/** Milliseconds left before the request's deadline (Infinity without one). */
function remainingMs() {
  const d = _llmTrace.getStore()?.deadlineAt;
  return d ? d - Date.now() : Infinity;
}

/** A provider-call timeout no longer than `ms` nor than the time left. */
const callTimeout = (ms) => AbortSignal.timeout(Math.max(500, Math.min(ms, remainingMs())));

function _recordCall(entry) {
  const store = _llmTrace.getStore();
  if (store) store.calls.push(entry);
}
const GROQ_API_URL   = `${process.env.AIVAIDYA_GROQ_BASE_URL || 'https://api.groq.com'}/openai/v1/chat/completions`;

// ─── Per-model config ─────────────────────────────────────────────────────────

const PROVIDERS = {
  gemini: { call: (...a) => callGemini(...a), keyVar: 'GEMINI_API_KEY', residencyVar: 'AIVAIDYA_GEMINI_RESIDENCY' },
  groq:   { call: (...a) => callGroq(...a),   keyVar: 'GROQ_API_KEY',   residencyVar: 'AIVAIDYA_GROQ_RESIDENCY' },
};

/**
 * Where a provider processes data (brief Phase 11.2): 'NON_IN' unless the operator states
 * that the configured endpoint is hosted in India (e.g. an India-region deployment) by
 * setting AIVAIDYA_<PROVIDER>_RESIDENCY=IN. NON_IN providers receive de-identified text only
 * (api/query_handler.js de-identifies before the pipeline) and never a file.
 */
function residencyOf(provider) {
  const v = process.env[PROVIDERS[provider]?.residencyVar || ''];
  return v === 'IN' ? 'IN' : 'NON_IN';
}

// Defaults are verified-callable as of 2026-08-19. The primary is deliberately a
// PINNED EXPLICIT VERSION, never a *-latest alias: an alias silently changing
// model behaviour underneath a clinical assistant is unacceptable, and CDSCO
// Algorithm Change Protocol expects a known model version. The alias sits one
// rung DOWN the chain, where drift is preferable to an outage.
const CHAIN_DEFAULTS = [
  { id: 'primary',   provider: 'gemini', env: 'AIVAIDYA_PRIMARY_MODEL',   fallback: 'gemini-3.5-flash' },
  { id: 'secondary', provider: 'gemini', env: 'AIVAIDYA_SECONDARY_MODEL', fallback: 'gemini-flash-latest' },
  { id: 'tertiary',  provider: 'groq',   env: 'AIVAIDYA_TERTIARY_MODEL',  fallback: 'openai/gpt-oss-120b' },
];

/** Resolve the chain from env at call time so tests can repoint it. */
function getChain() {
  return CHAIN_DEFAULTS.map(t => ({
    id: t.id,
    provider: t.provider,
    name: process.env[t.env] || t.fallback,
    call: PROVIDERS[t.provider].call,
    residency: residencyOf(t.provider),
    available: () => Boolean(process.env[PROVIDERS[t.provider].keyVar]),
  }));
}

/** Whether any configured provider may receive a document (only providers hosted in India). */
function canAnalyseFiles() {
  return getChain().some((t) => t.residency === 'IN' && t.available());
}

// ─── Gemini implementation ────────────────────────────────────────────────────

/**
 * Call Gemini generateContent API.
 *
 * @param {object} opts
 * @param {string}  opts.modelName
 * @param {string}  opts.systemPrompt
 * @param {string}  opts.userMessage
 * @param {Array}   opts.conversationHistory  — [{role, content}]
 * @param {number}  opts.maxTokens
 * @param {number}  opts.temperature
 * @param {object}  [opts.fileAttachment]     — { data: base64, mimeType }
 * @returns {Promise<string>}
 */
async function callGemini({ modelName, systemPrompt, userMessage, conversationHistory = [], maxTokens, temperature, fileAttachment }) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error('GEMINI_API_KEY not set');

  const contents = [];

  // Conversation history
  for (const turn of conversationHistory) {
    contents.push({
      role: turn.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: turn.content }],
    });
  }

  // Current user message (with optional file attachment)
  const userParts = [];
  if (fileAttachment?.data && fileAttachment?.mimeType) {
    userParts.push({
      inline_data: { mime_type: fileAttachment.mimeType, data: fileAttachment.data },
    });
  }
  userParts.push({ text: userMessage });
  contents.push({ role: 'user', parts: userParts });

  const body = {
    system_instruction: { parts: [{ text: systemPrompt }] },
    contents,
    generationConfig: {
      maxOutputTokens: maxTokens,
      temperature,
    },
  };

  const url = `${GEMINI_API_URL}/${modelName}:generateContent?key=${apiKey}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: callTimeout(30000),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    // Carry the status on the error object. Parsing it back out of the message
    // is how the old breaker decided what to do, and it could not tell a
    // permanent 404 from a transient 429.
    throw Object.assign(new Error(`Gemini ${res.status}: ${errText.slice(0, 200)}`), {
      status: res.status,
      retryAfterMs: parseRetryAfter(res.headers.get('retry-after')),
    });
  }

  const data = await res.json();
  recordUsage(modelName, data?.usageMetadata?.promptTokenCount, data?.usageMetadata?.candidatesTokenCount);
  const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!text) throw new Error('Gemini returned empty response');
  return text;
}

// ─── Groq implementation ──────────────────────────────────────────────────────

/**
 * Call Groq OpenAI-compatible chat completions API.
 *
 * @param {object} opts
 * @param {string}  opts.modelName
 * @param {string}  opts.systemPrompt
 * @param {string}  opts.userMessage
 * @param {Array}   opts.conversationHistory
 * @param {number}  opts.maxTokens
 * @param {number}  opts.temperature
 * @returns {Promise<string>}
 */
async function callGroq({ modelName, systemPrompt, userMessage, conversationHistory = [], maxTokens, temperature }) {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) throw new Error('GROQ_API_KEY not set');

  const messages = [{ role: 'system', content: systemPrompt }];

  for (const turn of conversationHistory) {
    messages.push({ role: turn.role, content: turn.content });
  }
  messages.push({ role: 'user', content: userMessage });

  const res = await fetch(GROQ_API_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: modelName,
      messages,
      max_tokens: Math.min(maxTokens, 8000), // Groq free tier cap
      temperature,
    }),
    signal: callTimeout(25000),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw Object.assign(new Error(`Groq ${res.status}: ${errText.slice(0, 200)}`), {
      status: res.status,
      retryAfterMs: parseRetryAfter(res.headers.get('retry-after')),
    });
  }

  const data = await res.json();
  recordUsage(modelName, data?.usage?.prompt_tokens, data?.usage?.completion_tokens);
  const text = data?.choices?.[0]?.message?.content;
  if (!text) throw new Error('Groq returned empty response');
  return text;
}

// ─── Retry helper ─────────────────────────────────────────────────────────────

function parseRetryAfter(header) {
  if (!header) return 0;
  const secs = parseFloat(header);
  if (!Number.isNaN(secs)) return secs * 1000;
  const when = Date.parse(header);
  return Number.isNaN(when) ? 0 : Math.max(0, when - Date.now());
}

// Ceiling on time spent waiting inside a single provider before failing over.
// Providers answer 429 with Retry-After values in the 8-60s range; honouring
// those literally would stall a clinical query for a minute on a provider that
// is already saturated, when the NEXT provider in the chain is probably free.
// Failing over fast beats waiting.
const MAX_BACKOFF_MS = parseInt(process.env.AIVAIDYA_MAX_BACKOFF_MS || '2000', 10);

/**
 * Retry a provider call with exponential backoff + jitter.
 *
 * Retries only what can plausibly succeed on a second attempt within the
 * backoff ceiling: 5xx, network errors, and 429 when Retry-After fits. Never
 * retries 400/401/403 (won't change) or 404 (model is gone -- fail over now).
 */
async function withRetry(fn, retries = 2) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const status = err.status || 0;

      if (status === 400 || status === 401 || status === 403 || status === 404) throw err;
      if (attempt === retries) throw err;

      const jitter = Math.random() * 250;
      const wait = err.retryAfterMs > 0
        ? err.retryAfterMs
        : Math.min(1000, 250 * 2 ** attempt) + jitter;
      if (wait > MAX_BACKOFF_MS) throw err;   // fail over instead of stalling
      if (wait >= remainingMs()) throw err;   // no retry past the request deadline
      await new Promise(r => setTimeout(r, wait));
    }
  }
  throw lastErr;
}

// ─── Quota circuit breaker ────────────────────────────────────────────────────
// When a provider returns 429 (quota/rate-limit), re-hitting it on every
// subsequent request wastes a full round-trip + timeout before failing over.
// We mark the model "tripped" for a cooldown window and skip straight to the
// next provider in the chain until the window expires.

const COOLDOWN_MS = parseInt(process.env.AIVAIDYA_QUOTA_COOLDOWN_MS || '60000', 10);
const CONSECUTIVE_FAILS_TO_TRIP = parseInt(process.env.AIVAIDYA_BREAKER_THRESHOLD || '3', 10);

const _cooldownUntil = new Map();   // model name -> epoch ms it may be retried
const _consecutiveFails = new Map(); // model name -> count
const _gone = new Set();            // model names that returned 404 (permanent)

function _isCoolingDown(modelName) {
  if (_gone.has(modelName)) return true;
  const until = _cooldownUntil.get(modelName);
  if (!until) return false;
  if (Date.now() >= until) {
    _cooldownUntil.delete(modelName);
    return false;
  }
  return true;
}

/**
 * A 404 means the model has been decommissioned. That does not heal on a
 * cooldown timer, so retrying it every request forever -- which is what the old
 * breaker did, because it only tripped on 429 -- burns a round-trip on every
 * single call. Mark it gone for the life of the process and say so loudly.
 */
function _markGone(modelName, detail) {
  if (_gone.has(modelName)) return;
  _gone.add(modelName);
  console.error(`[llm_client] FATAL: model "${modelName}" returned 404 and is being removed from the chain for this process. Update its env var. ${detail || ''}`);
}

function _recordFailure(modelName, status) {
  if (status === 404) return _markGone(modelName);
  const n = (_consecutiveFails.get(modelName) || 0) + 1;
  _consecutiveFails.set(modelName, n);
  if (status === 429 || status >= 500 || status === 0) {
    if (n >= CONSECUTIVE_FAILS_TO_TRIP || status === 429) {
      _cooldownUntil.set(modelName, Date.now() + COOLDOWN_MS);
    }
  }
}

function _recordSuccess(modelName) {
  _consecutiveFails.delete(modelName);
  _cooldownUntil.delete(modelName);
}

/** Test/ops hook: forget all breaker state. */
function resetBreakers() {
  _cooldownUntil.clear();
  _consecutiveFails.clear();
  _gone.clear();
}

// ─── Main entry point ─────────────────────────────────────────────────────────

/**
 * Call the LLM with automatic failover across the configured chain.
 *
 * @param {object} opts
 * @param {string}  opts.systemPrompt
 * @param {string}  opts.userMessage
 * @param {Array}   [opts.conversationHistory] - [{role, content}] prior turns
 * @param {number}  [opts.maxTokens]
 * @param {number}  [opts.temperature]
 * @param {object}  [opts.fileAttachment]      - { data: base64, mimeType }
 * @param {string}  [opts.preferModel]         - chain id to start from
 *
 * @returns {Promise<{text, model_used, provider, fallback_depth, provider_errors}>}
 * @throws {AllProvidersFailedError} only when every tier is exhausted. The
 *         caller is expected to degrade to retrieval-only rather than surface a
 *         500 -- see orchestrator.js.
 */
class AllProvidersFailedError extends Error {
  constructor(providerErrors) {
    super(`All LLM providers failed: ${providerErrors.map(e => e.error).join(' | ')}`);
    this.name = 'AllProvidersFailedError';
    this.provider_errors = providerErrors;
  }
}

async function callLLM(opts) {
  const maxTokens = opts.maxTokens ?? parseInt(process.env.AIVAIDYA_MAX_TOKENS || '1500', 10);
  const temperature = opts.temperature ?? parseFloat(process.env.AIVAIDYA_TEMPERATURE || '0.3');

  const chain = getChain();
  const providerErrors = [];

  let startIndex = 0;
  if (opts.preferModel) {
    const idx = chain.findIndex(m => m.id === opts.preferModel);
    if (idx !== -1) startIndex = idx;
  }

  for (let i = startIndex; i < chain.length; i++) {
    const tier = chain[i];
    const modelName = tier.name;

    if (!tier.available()) {
      providerErrors.push({ tier: tier.id, model: modelName, error: `${PROVIDERS[tier.provider].keyVar} not configured` });
      continue;
    }
    if (remainingMs() <= 500) {
      providerErrors.push({ tier: tier.id, model: modelName, error: 'request deadline reached' });
      continue;
    }
    if (opts.fileAttachment && tier.residency !== 'IN') {
      providerErrors.push({ tier: tier.id, model: modelName, error: 'documents are never sent to providers outside India' });
      continue;
    }
    if (_isCoolingDown(modelName)) {
      providerErrors.push({ tier: tier.id, model: modelName, error: _gone.has(modelName) ? 'model gone (404)' : 'circuit open (cooldown)' });
      continue;
    }

    try {
      const text = await withRetry(() =>
        tier.call({
          modelName,
          systemPrompt: opts.systemPrompt,
          userMessage: opts.userMessage,
          conversationHistory: opts.conversationHistory || [],
          maxTokens,
          temperature,
          fileAttachment: opts.fileAttachment,
        })
      );

      _recordSuccess(modelName);
      const depth = i - startIndex;
      if (depth > 0) {
        console.info(`[llm_client] failover to ${tier.id} (${modelName}) succeeded at depth ${depth}`);
      }

      const result = {
        text,
        model_used: modelName,
        provider: tier.provider,
        residency: tier.residency,
        fallback_depth: depth,
        provider_errors: providerErrors,
      };
      _recordCall({
        model_used: modelName,
        provider: tier.provider,
        residency: tier.residency,
        tier: tier.id,
        fallback_depth: depth,
        provider_errors: providerErrors,
      });
      return result;

    } catch (err) {
      const status = err.status || 0;
      _recordFailure(modelName, status);
      providerErrors.push({ tier: tier.id, model: modelName, status, error: err.message });
      console.warn(`[llm_client] ${tier.id} (${modelName}): ${err.message}`);
    }
  }

  _recordCall({ model_used: null, provider: null, tier: null, fallback_depth: null, provider_errors: providerErrors });
  console.error(`[llm_client] every tier failed: ${providerErrors.map(e => e.error).join(' | ')}`);
  throw new AllProvidersFailedError(providerErrors);
}

/**
 * Convenience: start from the last (cheapest/fastest) tier.
 */
async function callLLMFast(opts) {
  return callLLM({ ...opts, preferModel: 'tertiary', maxTokens: opts.maxTokens ?? 500 });
}

// --- Preflight ---------------------------------------------------------------

/**
 * Call every configured model once with a trivial prompt.
 *
 * This exists because a decommissioned model is invisible in normal operation:
 * it fails, the chain silently falls through, and answers keep appearing. Three
 * models died that way and nobody noticed. Enumerating the provider's model list
 * is NOT a substitute -- gemini-2.5-flash is listed by the models endpoint and
 * still 404s on generateContent -- so this actually invokes each one.
 *
 * @returns {Promise<{ok: boolean, results: Array}>}
 */
async function preflightModels() {
  const chain = getChain();
  const results = [];

  for (const tier of chain) {
    const modelName = tier.name;
    if (!tier.available()) {
      results.push({ tier: tier.id, model: modelName, status: 'no_api_key', ok: false, fatal: false });
      continue;
    }
    const t0 = Date.now();
    try {
      await tier.call({
        modelName,
        systemPrompt: 'You are a health check.',
        userMessage: 'Reply with the single word: ok',
        conversationHistory: [],
        maxTokens: 2000,
        temperature: 0,
      });
      results.push({ tier: tier.id, model: modelName, status: 'ok', ms: Date.now() - t0, ok: true, fatal: false });
    } catch (err) {
      const gone = err.status === 404;
      if (gone) _markGone(modelName, '(detected at preflight)');
      results.push({
        tier: tier.id, model: modelName, ms: Date.now() - t0,
        status: gone ? 'GONE_404' : `error_${err.status || 'network'}`,
        ok: false, fatal: gone, detail: err.message.slice(0, 160),
      });
    }
  }

  for (const r of results) {
    if (r.fatal) {
      console.error(`[preflight] FATAL  ${r.tier.padEnd(9)} ${r.model} -> ${r.status}. This model is decommissioned; update its env var.`);
    } else if (!r.ok) {
      console.warn(`[preflight] WARN   ${r.tier.padEnd(9)} ${r.model} -> ${r.status}`);
    } else {
      console.info(`[preflight] ok     ${r.tier.padEnd(9)} ${r.model} (${r.ms}ms)`);
    }
  }

  return { ok: results.some(r => r.ok) && !results.some(r => r.fatal), results };
}

// --- Config validation -------------------------------------------------------

/**
 * Fail fast on unset/invalid AI-Vaidya configuration rather than degrading
 * silently. Returns a list of problems; empty means healthy.
 */
function validateConfig() {
  const problems = [];

  if (!process.env.GEMINI_API_KEY && !process.env.GROQ_API_KEY) {
    problems.push('FATAL: neither GEMINI_API_KEY nor GROQ_API_KEY is set - no generation tier is reachable');
  }
  for (const t of CHAIN_DEFAULTS) {
    const name = process.env[t.env];
    if (!name) {
      problems.push(`WARN: ${t.env} unset, defaulting to "${t.fallback}"`);
    } else if (t.id === 'primary' && /-latest$/.test(name)) {
      problems.push(`WARN: ${t.env}="${name}" is a moving alias. Pin an explicit version as primary so model behaviour cannot change underneath a clinical assistant.`);
    }
  }
  const maxTokens = parseInt(process.env.AIVAIDYA_MAX_TOKENS || '1500', 10);
  if (Number.isNaN(maxTokens) || maxTokens < 1) problems.push('FATAL: AIVAIDYA_MAX_TOKENS is not a positive integer');
  const temp = parseFloat(process.env.AIVAIDYA_TEMPERATURE || '0.3');
  if (Number.isNaN(temp) || temp < 0 || temp > 2) problems.push('FATAL: AIVAIDYA_TEMPERATURE must be between 0 and 2');

  return problems;
}

module.exports = {
  runWithLlmTrace,
  getLlmTrace,
  getLlmUsage,
  recordUsage,
  remainingMs,
  callTimeout,
  callLLM,
  callLLMFast,
  callGemini,
  callGroq,
  preflightModels,
  validateConfig,
  getChain,
  canAnalyseFiles,
  residencyOf,
  resetBreakers,
  AllProvidersFailedError,
};
