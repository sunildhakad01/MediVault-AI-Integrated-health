// Obligation / visibility rules (brief §7.0.3): a small typed expression tree evaluated the
// same way in the UI and the API. No eval, no string DSL parsed at runtime.

export type Scalar = string | number | boolean | null;

export type Operand =
  | { field: string }
  | { actor: 'role' | 'workspace' | 'canPrescribeMedicines' }
  | { patient: 'ageYears' | 'sex' | 'pregnant' | 'allergyStatus' }
  | { value: Scalar };

export type Rule =
  | { op: 'and'; rules: Rule[] }
  | { op: 'or'; rules: Rule[] }
  | { op: 'not'; rule: Rule }
  | { op: 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte'; left: Operand; right: Operand }
  | { op: 'in'; left: Operand; values: Scalar[] }
  | { op: 'exists'; ref: Operand };

export interface RuleContext {
  fields: Readonly<Record<string, unknown>>;
  actor: Readonly<{ role?: string; workspace?: string; canPrescribeMedicines?: boolean }>;
  patient: Readonly<{
    ageYears?: number | null;
    sex?: string | null;
    pregnant?: boolean | null;
    allergyStatus?: string | null;
  }>;
}

function resolve(o: Operand, ctx: RuleContext): unknown {
  if ('field' in o) return ctx.fields[o.field];
  if ('actor' in o) return ctx.actor[o.actor];
  if ('patient' in o) return ctx.patient[o.patient];
  return o.value;
}

/** Present = not null/undefined, not a blank string, not an empty list. */
export function present(v: unknown): boolean {
  if (v === null || v === undefined) return false;
  if (typeof v === 'string') return v.trim() !== '';
  if (Array.isArray(v)) return v.length > 0;
  return true;
}

function compare(op: 'gt' | 'gte' | 'lt' | 'lte', a: unknown, b: unknown): boolean {
  // Ordering only between two numbers: a missing value never satisfies a threshold.
  if (typeof a !== 'number' || typeof b !== 'number') return false;
  if (op === 'gt') return a > b;
  if (op === 'gte') return a >= b;
  if (op === 'lt') return a < b;
  return a <= b;
}

export function evaluate(rule: Rule, ctx: RuleContext): boolean {
  switch (rule.op) {
    case 'and':
      return rule.rules.every((r) => evaluate(r, ctx));
    case 'or':
      return rule.rules.some((r) => evaluate(r, ctx));
    case 'not':
      return !evaluate(rule.rule, ctx);
    case 'eq':
      return resolve(rule.left, ctx) === resolve(rule.right, ctx);
    case 'neq':
      return resolve(rule.left, ctx) !== resolve(rule.right, ctx);
    case 'in': {
      const v = resolve(rule.left, ctx);
      // A list-valued field matches when any of its entries is in the set (e.g. selected procedures).
      return Array.isArray(v) ? v.some((x) => rule.values.includes(x as Scalar)) : rule.values.includes(v as Scalar);
    }
    case 'exists':
      return present(resolve(rule.ref, ctx));
    default:
      return compare(rule.op, resolve(rule.left, ctx), resolve(rule.right, ctx));
  }
}

// Builders keep definitions readable and typed.
export const field = (id: string): Operand => ({ field: id });
export const val = (v: Scalar): Operand => ({ value: v });
export const all = (...rules: Rule[]): Rule => ({ op: 'and', rules });
export const any = (...rules: Rule[]): Rule => ({ op: 'or', rules });
export const exists = (id: string): Rule => ({ op: 'exists', ref: field(id) });
export const eq = (id: string, v: Scalar): Rule => ({ op: 'eq', left: field(id), right: val(v) });
export const isIn = (id: string, values: Scalar[]): Rule => ({ op: 'in', left: field(id), values });
