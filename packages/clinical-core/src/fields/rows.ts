import type { CellSpec, ColumnSpec, ValueSpec } from './types.ts';

// 'rows' values: a table of structured rows, each a record of primitive cells (ROM per joint,
// strength per muscle group, precautions, goals …). Required / conditional / forbidden cells,
// unique keys and an exclusive "none" value are data on the column definitions, so one
// validator (and one grid control) serves every table.

type RowsSpec = Extract<ValueSpec, { type: 'rows' }>;
export type Row = Record<string, string | number | boolean>;

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const empty = (v: unknown) => v === undefined || v === null || (typeof v === 'string' && v.trim() === '');

export function cellProblem(spec: CellSpec, v: unknown): string | null {
  switch (spec.type) {
    case 'number':
      if (typeof v !== 'number' || !Number.isFinite(v)) return 'must be a number';
      if (spec.integer && !Number.isInteger(v)) return 'must be a whole number';
      return v < spec.min || v > spec.max ? `must be between ${spec.min} and ${spec.max}` : null;
    case 'text':
      return typeof v === 'string' && v.length <= spec.maxLength ? null : `is limited to ${spec.maxLength} characters`;
    case 'enum':
      return typeof v === 'string' && spec.values.includes(v) ? null : 'is not one of the allowed choices';
    case 'boolean':
      return typeof v === 'boolean' ? null : 'must be yes or no';
    case 'date': {
      if (typeof v !== 'string' || !DATE.test(v)) return 'must be a date (YYYY-MM-DD)';
      const d = new Date(`${v}T00:00:00Z`);
      return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v ? null : 'must be a date (YYYY-MM-DD)';
    }
  }
}

const holds = (row: Record<string, unknown>, cond: { column: string; values: readonly string[] }) =>
  typeof row[cond.column] === 'string' && cond.values.includes(row[cond.column] as string);

/** Whether a column must have a value in this row. */
export const columnRequired = (c: ColumnSpec, row: Record<string, unknown>) =>
  (c.required === true ||
    (c.requiredWhen !== undefined && holds(row, c.requiredWhen)) ||
    (c.requiredUnless !== undefined && !holds(row, c.requiredUnless))) &&
  !(c.forbiddenWhen !== undefined && holds(row, c.forbiddenWhen));

export function rowsProblem(spec: RowsSpec, v: unknown): string | null {
  if (!Array.isArray(v)) return 'must be a list of rows';
  if (v.length > spec.maxRows) return `is limited to ${spec.maxRows} rows`;
  const columns = new Map(spec.columns.map((c) => [c.id, c]));
  const keys = new Set<string>();
  for (const [i, row] of v.entries()) {
    const at = `row ${i + 1}`;
    if (!isObject(row)) return `${at} is not a row`;
    const extra = Object.keys(row).find((k) => !columns.has(k));
    if (extra) return `${at}: unknown column ${extra}`;
    for (const c of spec.columns) {
      const cell = row[c.id];
      if (empty(cell)) {
        if (columnRequired(c, row)) return `${at}: ${c.label.toLowerCase()} is required`;
        continue;
      }
      if (c.forbiddenWhen && holds(row, c.forbiddenWhen)) return `${at}: ${c.label.toLowerCase()} does not apply here`;
      const p = cellProblem(c.value, cell);
      if (p) return `${at}: ${c.label.toLowerCase()} ${p}`;
      if (c.allowedBy) {
        const allowed = c.allowedBy.map[String(row[c.allowedBy.column])];
        if (!allowed?.includes(cell as string))
          return `${at}: ${c.label.toLowerCase()} does not belong to that ${columns.get(c.allowedBy.column)?.label.toLowerCase() ?? c.allowedBy.column}`;
      }
    }
    if (spec.unique?.length) {
      const k = JSON.stringify(spec.unique.map((u) => row[u] ?? null));
      if (keys.has(k))
        return `${at}: the same ${spec.unique.map((u) => columns.get(u)?.label.toLowerCase() ?? u).join(' / ')} appears twice`;
      keys.add(k);
    }
  }
  const ex = spec.exclusive;
  if (ex && v.length > 1 && v.some((row) => isObject(row) && row[ex.column] === ex.value))
    return `"${ex.value.toLowerCase().replace(/_/g, ' ')}" cannot be combined with other rows`;
  return null;
}
