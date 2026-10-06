import * as React from 'react';
import { HOUSEHOLD_UNITS, MEAL_SLOTS, type MealSlot } from '@medivault/clinical-core/nutrition';
import type { Recall, RecallEntry } from '@medivault/clinical-core/fields';
import { Button } from '../ui/button';
import { Input, Select } from '../ui/field';

// 24-hour dietary recall by meal (brief §7.1): what was eaten, how much, in household units.

export const human = (code: string) => {
  const t = code.replace(/_/g, ' ').toLowerCase();
  return t.charAt(0).toUpperCase() + t.slice(1);
};

type Item = RecallEntry['items'][number];

export function RecallEditor({
  value,
  onChange,
  idPrefix,
}: {
  value: Recall | null;
  onChange: (v: Recall | null) => void;
  idPrefix: string;
}) {
  const recall: Recall = value ?? {};
  const set = (slot: MealSlot, entry: RecallEntry | null) => {
    const next: Recall = Object.fromEntries(
      Object.entries({ ...recall, [slot]: entry }).filter(([, e]) => e !== null),
    ) as Recall;
    onChange(Object.keys(next).length ? next : null);
  };
  const setItem = (slot: MealSlot, i: number, patch: Partial<Item>) => {
    const e = recall[slot] as RecallEntry;
    const items = e.items.map((it, j) =>
      j === i
        ? (Object.fromEntries(
            Object.entries({ ...it, ...patch }).filter(([, v]) => v !== undefined && v !== ''),
          ) as Item)
        : it,
    );
    set(slot, { ...e, items });
  };
  return (
    <div className="space-y-3">
      {MEAL_SLOTS.map((slot) => {
        const e = recall[slot];
        const label = human(slot);
        if (!e)
          return (
            <Button key={slot} variant="secondary" size="sm" onClick={() => set(slot, { items: [{ food: '' }] })}>
              Add {label.toLowerCase()}
            </Button>
          );
        return (
          <fieldset key={slot} className="space-y-2 rounded-xl border border-gray-300 p-3">
            <legend className="px-1 text-sm font-medium text-gray-900">{label}</legend>
            <label className="flex items-center gap-2 text-sm text-gray-900" htmlFor={`${idPrefix}-${slot}-time`}>
              Time
              <Input
                id={`${idPrefix}-${slot}-time`}
                type="time"
                className="max-w-[9rem]"
                value={e.time ?? ''}
                onChange={(ev) => set(slot, { ...e, time: ev.target.value || undefined })}
              />
            </label>
            {e.items.map((it, i) => (
              <div key={i} className="grid gap-2 sm:grid-cols-[2fr_1fr_1fr_auto] sm:items-end">
                <label className="text-sm text-gray-900" htmlFor={`${idPrefix}-${slot}-${i}-food`}>
                  Food
                  <Input
                    id={`${idPrefix}-${slot}-${i}-food`}
                    value={it.food}
                    maxLength={200}
                    onChange={(ev) => setItem(slot, i, { food: ev.target.value })}
                  />
                </label>
                <label className="text-sm text-gray-900" htmlFor={`${idPrefix}-${slot}-${i}-qty`}>
                  Quantity
                  <Input
                    id={`${idPrefix}-${slot}-${i}-qty`}
                    inputMode="decimal"
                    value={it.quantity ?? ''}
                    onChange={(ev) =>
                      setItem(slot, i, { quantity: ev.target.value === '' ? undefined : Number(ev.target.value) })
                    }
                  />
                </label>
                <label className="text-sm text-gray-900" htmlFor={`${idPrefix}-${slot}-${i}-unit`}>
                  Unit
                  <Select
                    id={`${idPrefix}-${slot}-${i}-unit`}
                    value={it.unit ?? ''}
                    onChange={(ev) => setItem(slot, i, { unit: (ev.target.value || undefined) as Item['unit'] })}
                  >
                    <option value="">—</option>
                    {HOUSEHOLD_UNITS.map((u) => (
                      <option key={u} value={u}>
                        {u}
                      </option>
                    ))}
                  </Select>
                </label>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() =>
                    set(slot, e.items.length > 1 ? { ...e, items: e.items.filter((_, j) => j !== i) } : null)
                  }
                >
                  Remove {it.food || `food ${i + 1}`}
                </Button>
              </div>
            ))}
            <Button
              variant="secondary"
              size="sm"
              onClick={() => set(slot, { ...e, items: [...e.items, { food: '' }] })}
            >
              Add food to {label.toLowerCase()}
            </Button>
          </fieldset>
        );
      })}
    </div>
  );
}
