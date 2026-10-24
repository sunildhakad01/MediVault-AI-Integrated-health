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

// Token usage and cost are attributed per request by llm_client (getLlmUsage) and priced in
// config/price_table.js (operator-supplied; none are shipped); recordUsage() adds each request's
// summary to the rolling counters here.

const MAX_SAMPLES = 500;
const _latencies = [];      // rolling total-latency samples (ms)
const _stageLatencies = {}; // stage → rolling samples
const _fresh = () => ({
  queries: 0, cacheHits: 0, ragUsed: 0, errors: 0,
  costUsd: 0, inputTokens: 0, outputTokens: 0, unpricedRequests: 0,
});
let _counters = _fresh();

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

      const trace = {
        portal: meta.portal,
        total_ms: total,
        stages_ms: spans,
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
    tokens: { input: _counters.inputTokens, output: _counters.outputTokens },
    // Cost of the priced requests only; requests that used an unpriced model are counted apart.
    total_cost_usd: Number(_counters.costUsd.toFixed(4)),
    unpriced_requests: _counters.unpricedRequests,
  };
}

/** Reset counters (tests). */
function reset() {
  _latencies.length = 0;
  for (const k of Object.keys(_stageLatencies)) delete _stageLatencies[k];
  _counters = _fresh();
}

/**
 * Adds one request's usage (config/price_table.js summariseUsage) to the rolling counters.
 * @param {{ inputTokens: number, outputTokens: number, costUsd: number | null }} usage
 */
function recordUsage(usage) {
  _counters.inputTokens += usage.inputTokens;
  _counters.outputTokens += usage.outputTokens;
  if (usage.costUsd === null) {
    if (usage.inputTokens + usage.outputTokens > 0) _counters.unpricedRequests++;
  } else _counters.costUsd += usage.costUsd;
}

module.exports = { newTrace, getStats, reset, recordUsage };
