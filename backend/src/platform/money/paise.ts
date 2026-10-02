// Money is stored and computed as integer paise (brief §3.5). Rupee decimals exist
// only at the edges (user input, display) and are converted here, exactly once.

/** "499.5" / 499.5 → 49950. Returns null for anything that is not a finite, non-negative amount. */
export function rupeesToPaise(value: unknown): number | null {
  const text = typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : '';
  // eslint-disable-next-line security/detect-unsafe-regex -- anchored, bounded; no catastrophic backtracking
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return null;
  const [whole = '0', frac = ''] = text.split('.');
  const paise = Number(whole) * 100 + Number(frac.padEnd(2, '0'));
  return Number.isSafeInteger(paise) ? paise : null;
}

/** 49950 → 499.5 (for legacy JSON responses only). */
export function paiseToRupees(paise: number | bigint | null | undefined): number | null {
  if (paise === null || paise === undefined) return null;
  return Number(paise) / 100;
}

/** GST on a paise amount at a rate in basis points (1800 = 18 %), rounded half up. */
export function gstPaise(subtotalPaise: number, rateBp: number): number {
  if (!Number.isSafeInteger(subtotalPaise) || subtotalPaise < 0)
    throw new RangeError('subtotalPaise must be a non-negative integer');
  if (!Number.isInteger(rateBp) || rateBp < 0 || rateBp > 10000) throw new RangeError('rateBp must be 0..10000');
  return Math.floor((subtotalPaise * rateBp + 5000) / 10000);
}

/** "₹1,234.50" in Indian digit grouping. */
export function formatInr(paise: number): string {
  return `₹${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
