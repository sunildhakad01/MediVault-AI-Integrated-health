// The API carries money as integer paise (brief §3.5). Rupees exist only in
// inputs and on screen; these convert exactly (no floating-point rounding).

/** "499.5" / 499.5 → 49950; null for anything that is not a non-negative amount with ≤ 2 decimals. */
export function rupeesToPaise(value) {
  const text = typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : '';
  // eslint-disable-next-line security/detect-unsafe-regex -- anchored, bounded; no catastrophic backtracking
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return null;
  const [whole = '0', frac = ''] = text.split('.');
  const paise = Number(whole) * 100 + Number(frac.padEnd(2, '0'));
  return Number.isSafeInteger(paise) ? paise : null;
}

/** 49950 → "499.50" (for an input field). */
export function paiseToRupeesText(paise) {
  if (paise === null || paise === undefined) return '';
  const n = Number(paise);
  return `${Math.trunc(n / 100)}.${String(Math.abs(n % 100)).padStart(2, '0')}`;
}

/** 49950 → "₹499.50" in Indian digit grouping. */
export function formatPaise(paise) {
  if (paise === null || paise === undefined) return '—';
  return `₹${(Number(paise) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
