import { fail, invalid, invalidItems, ok, sum, type CalcMeta, type CalcResult } from './core.ts';

// Outcome-measure scoring — brief §8.2 "Psychology / outcome measures". Only scoring rules and
// bands are here; item wording lives in the instrument registry (licence-gated, §7.0.13).

export const PHQ9: CalcMeta = { id: 'phq9', version: 1, outputUnit: '{score}', reference: 'Kroenke 2001' };
export function phq9(items: readonly number[]): CalcResult<{
  score: number;
  severity: 'minimal' | 'mild' | 'moderate' | 'moderately_severe' | 'severe';
  riskEscalation: boolean;
}> {
  const bad = invalidItems(items, 9, 0, 3);
  if (bad) return fail(bad);
  const score = sum(items);
  const severity =
    score <= 4
      ? 'minimal'
      : score <= 9
        ? 'mild'
        : score <= 14
          ? 'moderate'
          : score <= 19
            ? 'moderately_severe'
            : 'severe';
  // Item 9 > 0 ⇒ deterministic risk workflow (brief §7.4) — never AI.
  return ok({ score, severity, riskEscalation: (items[8] as number) > 0 });
}

export const GAD7: CalcMeta = { id: 'gad7', version: 1, outputUnit: '{score}', reference: 'Spitzer 2006' };
export function gad7(
  items: readonly number[],
): CalcResult<{ score: number; severity: 'minimal' | 'mild' | 'moderate' | 'severe' }> {
  const bad = invalidItems(items, 7, 0, 3);
  if (bad) return fail(bad);
  const score = sum(items);
  return ok({ score, severity: score <= 4 ? 'minimal' : score <= 9 ? 'mild' : score <= 14 ? 'moderate' : 'severe' });
}

type DassBand = 'normal' | 'mild' | 'moderate' | 'severe' | 'extremely_severe';
const band = (x: number, cuts: [number, number, number, number]): DassBand =>
  x <= cuts[0]
    ? 'normal'
    : x <= cuts[1]
      ? 'mild'
      : x <= cuts[2]
        ? 'moderate'
        : x <= cuts[3]
          ? 'severe'
          : 'extremely_severe';

export const DASS21: CalcMeta = { id: 'dass21', version: 1, outputUnit: '{score}', reference: 'Lovibond 1995' };
/** Raw subscale sums (7 items each, 0–21) — the item-to-subscale key comes from the instrument registry. */
export function dass21(raw: { depression: number; anxiety: number; stress: number }): CalcResult<{
  depression: { score: number; band: DassBand };
  anxiety: { score: number; band: DassBand };
  stress: { score: number; band: DassBand };
}> {
  const bad = invalid({
    depression: [raw?.depression, 0, 21],
    anxiety: [raw?.anxiety, 0, 21],
    stress: [raw?.stress, 0, 21],
  });
  if (bad) return fail(bad);
  const d = raw.depression * 2;
  const a = raw.anxiety * 2;
  const s = raw.stress * 2;
  return ok({
    depression: { score: d, band: band(d, [9, 13, 20, 27]) },
    anxiety: { score: a, band: band(a, [7, 9, 14, 19]) },
    stress: { score: s, band: band(s, [14, 18, 25, 33]) },
  });
}

export const K10: CalcMeta = { id: 'k10', version: 1, outputUnit: '{score}', reference: 'Andrews & Slade 2001' };
export function k10(
  items: readonly number[],
): CalcResult<{ score: number; level: 'low' | 'moderate' | 'high' | 'very_high' }> {
  const bad = invalidItems(items, 10, 1, 5);
  if (bad) return fail(bad);
  const score = sum(items);
  return ok({ score, level: score <= 15 ? 'low' : score <= 21 ? 'moderate' : score <= 29 ? 'high' : 'very_high' });
}

export const PCL5: CalcMeta = {
  id: 'pcl5',
  version: 1,
  outputUnit: '{score}',
  reference: 'US VA National Center for PTSD',
};
export function pcl5(items: readonly number[]): CalcResult<{ score: number; provisionalPositive: boolean }> {
  const bad = invalidItems(items, 20, 0, 4);
  if (bad) return fail(bad);
  const score = sum(items);
  return ok({ score, provisionalPositive: score >= 33 });
}

export const AUDIT: CalcMeta = { id: 'audit', version: 1, outputUnit: '{score}', reference: 'WHO AUDIT' };
/** Items 1–8 score 0–4; items 9–10 score 0, 2 or 4. */
export function auditScore(
  items: readonly number[],
): CalcResult<{ score: number; zone: 'low_risk' | 'hazardous' | 'harmful' | 'possible_dependence' }> {
  const bad = invalidItems(items, 10, 0, 4);
  if (bad) return fail(bad);
  for (const i of [8, 9]) {
    if (![0, 2, 4].includes(items[i] as number)) return fail(`item ${i + 1} must be 0, 2 or 4`);
  }
  const score = sum(items);
  return ok({
    score,
    zone: score <= 7 ? 'low_risk' : score <= 15 ? 'hazardous' : score <= 19 ? 'harmful' : 'possible_dependence',
  });
}

export const EPDS: CalcMeta = { id: 'epds', version: 1, outputUnit: '{score}', reference: 'Cox 1987' };
export function epds(
  items: readonly number[],
): CalcResult<{ score: number; probableDepression: boolean; riskEscalation: boolean }> {
  const bad = invalidItems(items, 10, 0, 3);
  if (bad) return fail(bad);
  const score = sum(items);
  return ok({ score, probableDepression: score >= 13, riskEscalation: (items[9] as number) > 0 });
}

export const RCI: CalcMeta = { id: 'rci', version: 1, outputUnit: '1', reference: 'Jacobson & Truax 1991' };
/** SEM = SD × √(1 − r); RCI = (X₂ − X₁) ÷ √(2 · SEM²); |RCI| > 1.96 is reliable change. SD and r come from the instrument registry. */
export function rci(input: {
  before: number;
  after: number;
  sd: number;
  reliability: number;
}): CalcResult<{ rci: number; reliable: boolean }> {
  const bad = invalid({
    before: [input.before, -1e6, 1e6],
    after: [input.after, -1e6, 1e6],
    SD: [input.sd, 1e-9, 1e6],
    reliability: [input.reliability, 0, 0.999999],
  });
  if (bad) return fail(bad);
  const sem = input.sd * Math.sqrt(1 - input.reliability);
  const value = (input.after - input.before) / Math.sqrt(2 * sem * sem);
  return ok({ rci: value, reliable: Math.abs(value) > 1.96 });
}
