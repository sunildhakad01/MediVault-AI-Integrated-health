import { fail, ok, type CalcResult } from '../calc/core.ts';

// Units (brief §3.5): values are stored in canonical SI-style units with their UCUM code;
// conversion happens only here. Factors are unit definitions or molar masses — not clinical
// thresholds.

export type Dimension = 'mass' | 'length' | 'temperature' | 'pressure' | 'glucose' | 'creatinine';

interface UnitDef {
  dimension: Dimension;
  /** value_canonical = value × factor + offset */
  factor: number;
  offset?: number;
  label: string;
}

/** Canonical unit per dimension (what the database stores). */
export const CANONICAL: Record<Dimension, string> = {
  mass: 'kg',
  length: 'cm',
  temperature: 'Cel',
  pressure: 'mm[Hg]',
  glucose: 'mmol/L',
  creatinine: 'umol/L',
};

export const UNITS: Record<string, UnitDef> = {
  kg: { dimension: 'mass', factor: 1, label: 'kg' },
  g: { dimension: 'mass', factor: 0.001, label: 'g' },
  '[lb_av]': { dimension: 'mass', factor: 0.45359237, label: 'lb' },
  cm: { dimension: 'length', factor: 1, label: 'cm' },
  m: { dimension: 'length', factor: 100, label: 'm' },
  mm: { dimension: 'length', factor: 0.1, label: 'mm' },
  '[in_i]': { dimension: 'length', factor: 2.54, label: 'in' },
  Cel: { dimension: 'temperature', factor: 1, label: '°C' },
  '[degF]': { dimension: 'temperature', factor: 5 / 9, offset: (-32 * 5) / 9, label: '°F' },
  'mm[Hg]': { dimension: 'pressure', factor: 1, label: 'mmHg' },
  kPa: { dimension: 'pressure', factor: 1 / 0.133322387415, label: 'kPa' },
  // Glucose C6H12O6: 180.156 g/mol → 1 mg/dL = 1 / 18.0156 mmol/L.
  'mmol/L': { dimension: 'glucose', factor: 1, label: 'mmol/L' },
  'mg/dL{glucose}': { dimension: 'glucose', factor: 1 / 18.0156, label: 'mg/dL' },
  // Creatinine C4H7N3O: 113.12 g/mol → 1 mg/dL = 88.42 µmol/L.
  'umol/L': { dimension: 'creatinine', factor: 1, label: 'µmol/L' },
  'mg/dL{creatinine}': { dimension: 'creatinine', factor: 88.42, label: 'mg/dL' },
};

export function convert(value: number, from: string, to: string): CalcResult<number> {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fail('value is missing');
  const a = UNITS[from];
  const b = UNITS[to];
  if (!a || !b) return fail(`unknown unit ${!a ? from : to}`);
  if (a.dimension !== b.dimension) return fail(`cannot convert ${a.label} to ${b.label}`);
  const canonical = value * a.factor + (a.offset ?? 0);
  return ok((canonical - (b.offset ?? 0)) / b.factor);
}

/** Converts to the canonical unit of the value's dimension. */
export function toCanonical(value: number, unit: string): CalcResult<{ value: number; unit: string }> {
  const def = UNITS[unit];
  if (!def) return fail(`unknown unit ${unit}`);
  const canonicalUnit = CANONICAL[def.dimension];
  const r = convert(value, unit, canonicalUnit);
  return r.ok ? ok({ value: r.value, unit: canonicalUnit }) : r;
}
