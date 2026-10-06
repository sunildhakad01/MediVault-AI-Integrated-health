import type { FormDefinition } from './types.ts';

// Structured diff between two versions of an encounter (brief §7.0.4: per field, not text).

export interface FieldChange {
  id: string;
  label: string;
  kind: 'added' | 'removed' | 'changed';
  before: unknown;
  after: unknown;
}

/** Stable comparison for JSON-shaped values (object key order does not matter). */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => sameValue(x, b[i]));
  const ka = Object.keys(a).filter((k) => (a as Record<string, unknown>)[k] !== undefined);
  const kb = Object.keys(b).filter((k) => (b as Record<string, unknown>)[k] !== undefined);
  return (
    ka.length === kb.length &&
    ka.every((k) => sameValue((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
  );
}

const has = (v: unknown) => v !== undefined && v !== null;

/** Changes from `before` to `after`, in form order; fields not in the form come last by id. */
export function diffValues(
  form: FormDefinition,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): FieldChange[] {
  const labels = new Map(form.fields.map((f) => [f.id, f.label]));
  const order = form.fields.map((f) => f.id);
  const extra = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((id) => !labels.has(id)).sort();
  const changes: FieldChange[] = [];
  for (const id of [...order, ...extra]) {
    const a = before[id];
    const b = after[id];
    if (!has(a) && !has(b)) continue;
    const kind = !has(a) ? 'added' : !has(b) ? 'removed' : sameValue(a, b) ? null : 'changed';
    if (kind)
      changes.push({ id, label: labels.get(id) ?? id, kind, before: has(a) ? a : null, after: has(b) ? b : null });
  }
  return changes;
}
