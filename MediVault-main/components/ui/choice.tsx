import * as React from 'react';
import { cn } from '../../lib/cn';

// Choice controls built on native radios/checkbox semantics so keyboard and screen readers
// work without extra scripting. Each group needs an accessible name (`label`).

interface Option<V extends string> {
  value: V;
  label: React.ReactNode;
}

interface SegmentedProps<V extends string> {
  label: string;
  /** Hide the visible legend (it stays available to assistive technology). */
  hideLabel?: boolean;
  options: readonly Option<V>[];
  value: V | null;
  onChange: (value: V) => void;
  name?: string;
  disabled?: boolean;
  className?: string;
}

const pill =
  'inline-flex items-center justify-center min-h-[44px] px-3 text-sm font-medium cursor-pointer select-none ' +
  'border border-gray-400 text-gray-900 bg-white peer-checked:bg-teal-700 peer-checked:text-white ' +
  'peer-checked:border-teal-700 peer-focus-visible:ring-2 peer-focus-visible:ring-teal-700 peer-focus-visible:ring-offset-1 ' +
  'peer-disabled:opacity-50';

/** One of a few mutually exclusive options (radiogroup). */
export function SegmentedControl<V extends string>({
  label,
  hideLabel,
  options,
  value,
  onChange,
  name,
  disabled,
  className,
}: SegmentedProps<V>) {
  const auto = React.useId();
  const group = name ?? `seg${auto.replace(/:/g, '')}`;
  return (
    <fieldset className={cn('min-w-0', className)} disabled={disabled}>
      <legend className={cn('mb-1 text-sm font-medium text-gray-900', hideLabel && 'sr-only')}>{label}</legend>
      <div className="inline-flex flex-wrap gap-0 [&>*:first-child>span]:rounded-l-xl [&>*:last-child>span]:rounded-r-xl">
        {options.map((o) => (
          <label key={o.value} className="relative -ml-px first:ml-0">
            <input
              type="radio"
              name={group}
              value={o.value}
              checked={value === o.value}
              onChange={() => onChange(o.value)}
              className="peer sr-only"
            />
            <span className={pill}>{o.label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export type TriStateValue = 'POSITIVE' | 'NEGATIVE' | 'NOT_TESTED';
const TRI: readonly Option<TriStateValue>[] = [
  { value: 'POSITIVE', label: 'Positive' },
  { value: 'NEGATIVE', label: 'Negative' },
  { value: 'NOT_TESTED', label: 'Not tested' },
];

/**
 * Bedside sign / screening result. "Not tested" is its own value and is never stored as
 * negative (brief §7.2); there is no implicit default.
 */
export function TriState(props: Omit<SegmentedProps<TriStateValue>, 'options'>) {
  return <SegmentedControl {...props} options={TRI} />;
}

/** Numeric rating scale 0–10 (pain, itch, motivation). */
export function NumericRatingScale({
  label,
  value,
  onChange,
  anchors = ['No pain', 'Worst imaginable'],
  className,
}: {
  label: string;
  value: number | null;
  onChange: (v: number) => void;
  anchors?: [string, string];
  className?: string;
}) {
  const options = Array.from({ length: 11 }, (_, i) => ({ value: String(i), label: String(i) }));
  return (
    <div className={className}>
      <SegmentedControl
        label={label}
        options={options}
        value={value === null ? null : String(value)}
        onChange={(v) => onChange(Number(v))}
      />
      <div className="mt-1 flex justify-between text-xs text-gray-600" aria-hidden="true">
        <span>0 — {anchors[0]}</span>
        <span>10 — {anchors[1]}</span>
      </div>
    </div>
  );
}

/** An on/off choice shown as a chip (aria-pressed). */
export function ToggleChip({
  pressed,
  onPressedChange,
  children,
  className,
  ...props
}: Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'onChange'> & {
  pressed: boolean;
  onPressedChange: (pressed: boolean) => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={() => onPressedChange(!pressed)}
      className={cn(
        'inline-flex items-center min-h-[44px] rounded-full border px-4 text-sm font-medium',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-700',
        pressed ? 'bg-teal-700 border-teal-700 text-white' : 'bg-white border-gray-400 text-gray-900',
        className,
      )}
      {...props}
    >
      {children}
    </button>
  );
}

/**
 * A number whose unit is part of the value, not of the label (brief §7.0.3). Empty input is
 * `null`, never 0; out-of-range values are reported by the caller's validation.
 */
export function NumberWithUnit({
  id,
  value,
  onChange,
  unit,
  min,
  max,
  step = 'any',
  ...aria
}: {
  id: string;
  value: number | null;
  onChange: (v: number | null) => void;
  unit: string;
  min?: number;
  max?: number;
  step?: number | 'any';
  'aria-describedby'?: string;
  'aria-invalid'?: boolean;
}) {
  const unitId = `${id}-unit`;
  return (
    <div className="flex items-stretch">
      <input
        id={id}
        type="number"
        inputMode="decimal"
        value={value ?? ''}
        min={min}
        max={max}
        step={step}
        onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))}
        aria-describedby={[aria['aria-describedby'], unitId].filter(Boolean).join(' ')}
        aria-invalid={aria['aria-invalid']}
        className={cn(
          'w-full rounded-l-xl border border-gray-400 px-3 py-2 text-sm min-h-[44px]',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-700 aria-[invalid=true]:border-red-700',
        )}
      />
      <span
        id={unitId}
        className="inline-flex items-center rounded-r-xl border border-l-0 border-gray-400 bg-gray-100 px-3 text-sm text-gray-800"
      >
        {unit}
      </span>
    </div>
  );
}

export type DurationUnit = 'hours' | 'days' | 'weeks' | 'months' | 'years';

/** "3 weeks" style duration: a count and a unit, both required to mean anything. */
export function DurationControl({
  label,
  value,
  onChange,
}: {
  label: string;
  value: { amount: number | null; unit: DurationUnit };
  onChange: (v: { amount: number | null; unit: DurationUnit }) => void;
}) {
  const auto = React.useId();
  const base = `dur${auto.replace(/:/g, '')}`;
  return (
    <fieldset>
      <legend className="mb-1 text-sm font-medium text-gray-900">{label}</legend>
      <div className="flex gap-2">
        <label htmlFor={`${base}-n`} className="sr-only">
          {label} — amount
        </label>
        <input
          id={`${base}-n`}
          type="number"
          min={0}
          inputMode="numeric"
          value={value.amount ?? ''}
          onChange={(e) => onChange({ ...value, amount: e.target.value === '' ? null : Number(e.target.value) })}
          className="w-24 rounded-xl border border-gray-400 px-3 py-2 text-sm min-h-[44px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-700"
        />
        <label htmlFor={`${base}-u`} className="sr-only">
          {label} — unit
        </label>
        <select
          id={`${base}-u`}
          value={value.unit}
          onChange={(e) => onChange({ ...value, unit: e.target.value as DurationUnit })}
          className="rounded-xl border border-gray-400 px-3 py-2 text-sm min-h-[44px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-700"
        >
          {(['hours', 'days', 'weeks', 'months', 'years'] as const).map((u) => (
            <option key={u} value={u}>
              {u}
            </option>
          ))}
        </select>
      </div>
    </fieldset>
  );
}
