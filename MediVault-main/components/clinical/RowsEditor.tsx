import * as React from 'react';
import { columnRequired, type ColumnSpec, type Row } from '@medivault/clinical-core/fields';
import { Button } from '../ui/button';
import { DateField, Input, Select } from '../ui/field';
import { human } from './RecallEditor';

// A table of structured rows (ROM per joint, strength per muscle group, precautions, goals …).
// Each row is a fieldset whose cells follow the column definitions from clinical-core: cells
// that do not apply to the row (e.g. a side for the spine) are not shown, choices that depend
// on another cell (a movement of the chosen joint) are filtered, and required cells are marked.

const forbidden = (c: ColumnSpec, row: Row) =>
  !!c.forbiddenWhen && c.forbiddenWhen.values.includes(String(row[c.forbiddenWhen.column] ?? ''));
const choices = (c: ColumnSpec, row: Row): readonly string[] => {
  if (c.value.type !== 'enum') return [];
  if (!c.allowedBy) return c.value.values;
  return c.allowedBy.map[String(row[c.allowedBy.column] ?? '')] ?? [];
};
const unitOf = (u?: string) => (u === 'deg' ? '°' : (u ?? ''));

export function RowsEditor({
  idPrefix,
  label,
  columns,
  maxRows,
  value,
  onChange,
}: {
  idPrefix: string;
  label: string;
  columns: readonly ColumnSpec[];
  maxRows: number;
  value: Row[] | null;
  onChange: (rows: Row[] | null) => void;
}) {
  const rows = value ?? [];
  const setCell = (i: number, id: string, v: string | number | boolean | undefined) => {
    const next = rows.map((r, j) => {
      if (j !== i) return r;
      let updated: Row = Object.fromEntries(
        Object.entries({ ...r, [id]: v }).filter(([, x]) => x !== undefined && x !== ''),
      ) as Row;
      // A cell that no longer applies, or a choice no longer allowed, is cleared.
      updated = Object.fromEntries(
        Object.entries(updated).filter(([k, x]) => {
          const c = columns.find((col) => col.id === k);
          if (!c) return true;
          if (forbidden(c, updated)) return false;
          return !c.allowedBy || choices(c, updated).includes(String(x));
        }),
      ) as Row;
      return updated;
    });
    onChange(next);
  };
  const remove = (i: number) => {
    const next = rows.filter((_, j) => j !== i);
    onChange(next.length ? next : null);
  };

  return (
    <div className="space-y-2">
      {rows.map((row, i) => (
        <fieldset key={i} className="rounded-xl border border-gray-200 p-3">
          <legend className="px-1 text-xs font-medium text-gray-700">
            {label} — row {i + 1}
          </legend>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {columns.map((c) => {
              if (forbidden(c, row)) return null;
              const id = `${idPrefix}-${i}-${c.id}`;
              const req = columnRequired(c, row);
              const name = `${c.label}${unitOf(c.unit) ? ` (${unitOf(c.unit)})` : ''}`;
              const cell = row[c.id];
              let control: React.ReactNode;
              switch (c.value.type) {
                case 'enum':
                  control = (
                    <Select
                      id={id}
                      aria-required={req || undefined}
                      value={typeof cell === 'string' ? cell : ''}
                      onChange={(e) => setCell(i, c.id, e.target.value || undefined)}
                    >
                      <option value="">{req ? 'Choose…' : 'Not recorded'}</option>
                      {choices(c, row).map((v) => (
                        <option key={v} value={v}>
                          {human(v)}
                        </option>
                      ))}
                    </Select>
                  );
                  break;
                case 'number': {
                  const spec = c.value;
                  control = (
                    <Input
                      id={id}
                      type="number"
                      inputMode="decimal"
                      aria-required={req || undefined}
                      min={spec.min}
                      max={spec.max}
                      step={spec.integer ? 1 : 'any'}
                      value={typeof cell === 'number' ? cell : ''}
                      onChange={(e) => setCell(i, c.id, e.target.value === '' ? undefined : Number(e.target.value))}
                    />
                  );
                  break;
                }
                case 'date':
                  control = (
                    <DateField
                      id={id}
                      aria-required={req || undefined}
                      value={typeof cell === 'string' ? cell : ''}
                      onChange={(e) => setCell(i, c.id, e.target.value || undefined)}
                    />
                  );
                  break;
                case 'boolean':
                  control = (
                    <input
                      id={id}
                      type="checkbox"
                      className="h-5 w-5"
                      checked={cell === true}
                      onChange={(e) => setCell(i, c.id, e.target.checked ? true : undefined)}
                    />
                  );
                  break;
                default:
                  control = (
                    <Input
                      id={id}
                      aria-required={req || undefined}
                      maxLength={c.value.maxLength}
                      value={typeof cell === 'string' ? cell : ''}
                      onChange={(e) => setCell(i, c.id, e.target.value || undefined)}
                    />
                  );
              }
              return (
                <div key={c.id} className={c.value.type === 'boolean' ? 'flex items-center gap-2 pt-6' : 'space-y-1'}>
                  <label htmlFor={id} className="block text-sm text-gray-900">
                    {name}
                    {req && (
                      <span className="text-red-700" aria-hidden="true">
                        {' '}
                        *
                      </span>
                    )}
                  </label>
                  {control}
                </div>
              );
            })}
          </div>
          <Button variant="ghost" size="sm" className="mt-2" onClick={() => remove(i)}>
            Remove row {i + 1}
          </Button>
        </fieldset>
      ))}
      <Button variant="secondary" size="sm" disabled={rows.length >= maxRows} onClick={() => onChange([...rows, {}])}>
        Add {label.toLowerCase().replace(/\s*\(.*\)$/, '')} row
      </Button>
    </div>
  );
}
