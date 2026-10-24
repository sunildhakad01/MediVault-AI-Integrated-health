// @ts-check
// AI-Vaidya — price_table.js | MediVault Platform
// ================================================
// Model prices for cost accounting and cost caps (Phase 11.12, AI-10), in US dollars per one
// million input and output tokens. MediVault ships NO prices: provider price lists change, and
// a stale number would make every cost and cap wrong without anyone noticing. The operator
// sets the current prices from the provider's own price page:
//   AIVAIDYA_PRICE_TABLE='{"gemini-3.5-flash":{"inputPer1M":0.0,"outputPer1M":0.0}, ...}'
// A request whose models are not all priced has an unknown cost (null), never a guessed one;
// token counts are always recorded and the token caps apply regardless.

/** @typedef {{ inputPer1M: number, outputPer1M: number }} Price */
/** @typedef {{ model: string, inputTokens: number, outputTokens: number }} Usage */

let cached = { raw: /** @type {string | undefined} */ (undefined), table: /** @type {Record<string, Price>} */ ({}) };

/** @returns {Record<string, Price>} */
function priceTable() {
  const raw = process.env.AIVAIDYA_PRICE_TABLE;
  if (raw === cached.raw) return cached.table;
  /** @type {Record<string, Price>} */
  const table = {};
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      for (const [model, p] of Object.entries(parsed ?? {})) {
        const i = Number(p?.inputPer1M);
        const o = Number(p?.outputPer1M);
        if (Number.isFinite(i) && i >= 0 && Number.isFinite(o) && o >= 0) table[model] = { inputPer1M: i, outputPer1M: o };
      }
    } catch {
      console.error('[price_table] AIVAIDYA_PRICE_TABLE is not valid JSON; costs are unknown');
    }
  }
  cached = { raw, table };
  return table;
}

/**
 * Totals for one request: tokens always, cost only when every model used is priced.
 * @param {Usage[]} usage
 */
function summariseUsage(usage) {
  const table = priceTable();
  let inputTokens = 0;
  let outputTokens = 0;
  let cost = 0;
  let priced = true;
  for (const u of usage) {
    inputTokens += u.inputTokens;
    outputTokens += u.outputTokens;
    const p = table[u.model];
    if (!p) priced = false;
    else cost += (u.inputTokens * p.inputPer1M + u.outputTokens * p.outputPer1M) / 1_000_000;
  }
  return { inputTokens, outputTokens, costUsd: usage.length && priced ? Number(cost.toFixed(8)) : null, models: [...new Set(usage.map((u) => u.model))] };
}

module.exports = { priceTable, summariseUsage };
