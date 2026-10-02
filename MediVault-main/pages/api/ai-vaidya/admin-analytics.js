// AI-Vaidya — pages/api/ai-vaidya/admin-analytics.js | MediVault Platform
// =========================================================================
// POST /api/ai-vaidya/admin-analytics  { question }
// Admin/hospital text-to-SQL over the loaded AIKosh structured tables (HMIS,
// hospital directory, NFHS) — Roadmap E3. This is the in-app wiring of the
// structured path: the admin portal asks a data question, gets a natural-language
// answer + the SQL + rows. SELECT-only, aikosh_-scoped, LIMIT-enforced.
//
// Aggregate/operational data only — the AIKosh tables contain NO patient PHI,
// consistent with the admin portal policy (never patient-specific).

import { answer } from '../../../ai_vaidya/rag/structured/text_to_sql';
import { callLLM } from '../../../ai_vaidya/core/llm_client';
import { verifyWithBackend } from '../../../ai_vaidya/api/backend_auth';

function getToken(req) {
  const a = req.headers.authorization || req.headers.Authorization || '';
  return a.startsWith('Bearer ') ? a.slice(7) : a;
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  // Admin / hospital only — this is operational analytics, not clinical or PHI.
  const user = await verifyWithBackend(getToken(req));
  const role = user?.userType || user?.role;
  if (!user || !['admin', 'hospital', 'hospital_admin'].includes(role)) {
    return res.status(403).json({ error: 'Admin or hospital access required.' });
  }

  const question = (req.body?.question || req.body?.query || '').toString().trim();
  if (!question) return res.status(400).json({ error: 'question is required' });

  try {
    const result = await answer(question, { maxRows: 100 });

    // Natural-language summary of the rows (best-effort; falls back to raw rows).
    let summary = null;
    try {
      const sample = JSON.stringify(result.rows.slice(0, 20));
      const { text } = await callLLM({
        systemPrompt: 'You summarise query results for a hospital administrator in 1–3 sentences. State the numbers plainly. No preamble.',
        userMessage: `Question: ${question}\nColumns: ${result.columns.join(', ')}\nRows: ${sample}\n\nSummary:`,
        maxTokens: 180,
        temperature: 0.2,
      });
      summary = (text || '').trim() || null;
    } catch (_) { /* summary optional */ }

    return res.status(200).json({
      summary,
      sql: result.sql,
      columns: result.columns,
      rows: result.rows,
      row_count: result.rows.length,
      table_scope: result.table_scope,
      disclaimer: '📊 Aggregate operational data from AIKosh public datasets. No patient information.',
    });
  } catch (err) {
    const msg = String(err.message || err);
    // No data loaded yet is an expected, actionable state — not a 500.
    if (/no aikosh_ tables/i.test(msg)) {
      return res.status(200).json({
        summary: null,
        rows: [],
        message: 'No AIKosh datasets are loaded yet. Load a CSV first: npm run sql:load <file.csv> (e.g. the National Hospital Directory), then ask again.',
      });
    }
    return res.status(400).json({ error: msg });
  }
}
