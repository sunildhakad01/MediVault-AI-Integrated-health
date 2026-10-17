// AI-Vaidya — telemetry.js | MediVault Platform
// ================================================
// Per-stage observability for the RAG pipeline (Roadmap D). "You cannot debug
// RAG without per-stage traces." Records a span timeline (intent → retrieve →
// rerank → generate → guardrail), token/cost attribution, and maintains rolling
// latency percentiles (p50/p95/p99) as first-class SLOs.
//
// Zero external dependencies. If OpenTelemetry is later added, `finish()`'s
// structured output maps directly onto an OTel span tree. Enable verbose
// per-query trace logging with AIVAIDYA_TRACE=true.

// Rough output/input blended pricing (USD per 1K tokens) for cost attribution.
// Approximate — for relative cost tracking, not billing.
const MODEL_COST_PER_1K = {
  'gemini-2.0-flash': 0.0002,
  'gemini-1.5-flash': 0.0002,
  'llama-3.3-70b-versatile': 0.0001,
  'llama-3.1-8b-instant': 0.00005,
  default: 0.0002,
};

const MAX_SAMPLES = 500;
const _latencies = [];      // rolling total-latency samples (ms)
const _stageLatencies = {}; // stage → rolling samples
let _counters = { queries: 0, cacheHits: 0, ragUsed: 0, errors: 0, costUsd: 0 };

function _record(arr, v) {
  arr.push(v);
  if (arr.length > MAX_SAMPLES) arr.shift();
}

function _percentile(arr, p) {
  if (arr.length === 0) return 0;
  const sorted = [...arr].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return Math.round(sorted[idx]);
}

/**
 * Create a trace for one query.
 * @param {object} meta - { query, portal, ... } (query is truncated in logs)
 */
function newTrace(meta = {}) {
  const startedAt = Date.now();
  const spans = {};       // name → ms
  const marks = {};       // name → start epoch (open spans)
  let costUsd = 0;
  const tokenTotals = { input: 0, output: 0 };

  return {
    meta,
    /** Begin a stage; returns a function that ends it. */
    span(name) {
      marks[name] = Date.now();
      return () => { spans[name] = Date.now() - marks[name]; };
    },
    /** Convenience: time an async fn as a span. */
    async measure(name, fn) {
      const end = this.span(name);
      try { return await fn(); }
      finally { end(); }
    },
    /** Attribute LLM token usage + cost to this query. */
    addCost({ model, inputTokens = 0, outputTokens = 0 }) {
      const rate = MODEL_COST_PER_1K[model] || MODEL_COST_PER_1K.default;
      costUsd += ((inputTokens + outputTokens) / 1000) * rate;
      tokenTotals.input += inputTokens;
      tokenTotals.output += outputTokens;
    },
    /** Finalise: update rolling SLOs and return the structured trace. */
    finish({ ragUsed = false, cached = false, error = false, degraded = false, generation = null } = {}) {
      const total = Date.now() - startedAt;
      _record(_latencies, total);
      for (const [name, ms] of Object.entries(spans)) {
        (_stageLatencies[name] = _stageLatencies[name] || []);
        _record(_stageLatencies[name], ms);
      }
      _counters.queries++;
      if (cached) _counters.cacheHits++;
      if (ragUsed) _counters.ragUsed++;
      if (error) _counters.errors++;
      _counters.costUsd += costUsd;

      const trace = {
        portal: meta.portal,
        total_ms: total,
        stages_ms: spans,
        cost_usd: Number(costUsd.toFixed(6)),
        tokens: tokenTotals,
        ragUsed, cached, error, degraded,
        // D-2.3: which model actually answered, how far down the chain it was,
        // and what every tier above it said on the way. Without this a silent
        // failover is indistinguishable from a healthy primary.
        model_used: generation?.model_used ?? null,
        residency: generation?.residency ?? null,
        fallback_depth: generation?.fallback_depth ?? null,
        provider_errors: generation?.provider_errors ?? [],
      };
      if (process.env.AIVAIDYA_TRACE === 'true') {
        console.info('[telemetry]', JSON.stringify(trace));
      }
      return trace;
    },
  };
}

/**
 * Aggregate SLOs / counters for an observability endpoint or health check.
 */
function getStats() {
  const stageP95 = {};
  for (const [name, arr] of Object.entries(_stageLatencies)) stageP95[name] = _percentile(arr, 95);
  return {
    queries: _counters.queries,
    cache_hit_rate: _counters.queries ? +(_counters.cacheHits / _counters.queries).toFixed(3) : 0,
    rag_used_rate: _counters.queries ? +(_counters.ragUsed / _counters.queries).toFixed(3) : 0,
    error_rate: _counters.queries ? +(_counters.errors / _counters.queries).toFixed(3) : 0,
    latency_ms: {
      p50: _percentile(_latencies, 50),
      p95: _percentile(_latencies, 95),
      p99: _percentile(_latencies, 99),
    },
    stage_p95_ms: stageP95,
    total_cost_usd: Number(_counters.costUsd.toFixed(4)),
  };
}

/** Reset counters (tests). */
function reset() {
  _latencies.length = 0;
  for (const k of Object.keys(_stageLatencies)) delete _stageLatencies[k];
  _counters = { queries: 0, cacheHits: 0, ragUsed: 0, errors: 0, costUsd: 0 };
}

module.exports = { newTrace, getStats, reset };
