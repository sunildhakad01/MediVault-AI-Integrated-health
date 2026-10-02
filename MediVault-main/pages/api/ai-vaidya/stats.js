// AI-Vaidya — pages/api/ai-vaidya/stats.js | MediVault Platform
// ==============================================================
// GET /api/ai-vaidya/stats — RAG pipeline observability (Roadmap D).
// Returns rolling SLOs: latency p50/p95/p99, per-stage p95, cache-hit rate,
// RAG-usage rate, error rate, and cumulative cost. In-process, no PHI.
//
// Internal / same-origin only (mirrors audit.js) — these are operational
// metrics for the admin/ops view, not patient data.

const telemetry = require('../../../ai_vaidya/core/telemetry');

function isInternalRequest(req) {
  const host = req.headers.host || '';
  const secret = process.env.AIVAIDYA_INTERNAL_SECRET;
  // An unset secret must not match a missing header (undefined === undefined).
  if (secret && req.headers['x-internal-request'] === secret) return true;
  if (host.startsWith('localhost') || host.startsWith('127.0.0.1')) return true;
  return false;
}

export default function handler(req, res) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }
  if (!isInternalRequest(req)) {
    return res.status(403).json({ error: 'Stats are internal only.' });
  }
  return res.status(200).json({
    ok: true,
    generated_at: new Date().toISOString(),
    stats: telemetry.getStats(),
  });
}
