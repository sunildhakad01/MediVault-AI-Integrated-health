// Computed-value register (brief §7.0.8). Every calculator is pure and versioned; invalid or
// missing input gives no value and a reason — never a guessed number. Results are stored by
// the API with calcId + calcVersion + the input snapshot and are never editable.

export type CalcResult<T> = { ok: true; value: T } | { ok: false; reason: string };

export interface CalcMeta {
  id: string;
  version: number;
  outputUnit: string;
  /** Citation, exactly as listed in brief §8.2 / §8.4. */
  reference: string;
}

export const ok = <T>(value: T): CalcResult<T> => ({ ok: true, value });
export const fail = (reason: string): CalcResult<never> => ({ ok: false, reason });

/**
 * Checks that every named input is a finite number within [min, max]; returns the first
 * problem as a human-readable reason, or null when all are valid.
 */
export function invalid(inputs: Record<string, [unknown, number, number]>): string | null {
  for (const [name, [v, min, max]] of Object.entries(inputs)) {
    if (typeof v !== 'number' || !Number.isFinite(v)) return `${name} is missing`;
    if (v < min || v > max) return `${name} must be between ${min} and ${max}`;
  }
  return null;
}

/** Integer item scores, each within [min, max], exactly `count` of them. */
export function invalidItems(items: unknown, count: number, min: number, max: number): string | null {
  if (!Array.isArray(items) || items.length !== count) return `exactly ${count} item scores are required`;
  for (const [i, v] of items.entries()) {
    if (!Number.isInteger(v) || (v as number) < min || (v as number) > max) {
      return `item ${i + 1} must be a whole number from ${min} to ${max}`;
    }
  }
  return null;
}

export const sum = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0);

export type Sex = 'female' | 'male';
export const isSex = (s: unknown): s is Sex => s === 'female' || s === 'male';
