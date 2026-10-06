import { fail, invalid, ok, type CalcMeta, type CalcResult } from './core.ts';

// Physiotherapy — brief §8.2 "Physiotherapy". Fall-risk flags are information only.

export const GAIT_SPEED: CalcMeta = {
  id: 'gait_speed',
  version: 1,
  outputUnit: 'm/s',
  reference: 'Distance ÷ time (10MWT: timed middle segment)',
};
export function gaitSpeed(distanceM: number, timeS: number): CalcResult<number> {
  const bad = invalid({ distance: [distanceM, 0.1, 1000], time: [timeS, 0.1, 3600] });
  if (bad) return fail(bad);
  return ok(distanceM / timeS);
}

export const LSI_PCT: CalcMeta = {
  id: 'lsi_pct',
  version: 1,
  outputUnit: '%',
  reference: 'Involved ÷ uninvolved × 100',
};
export function limbSymmetryIndex(involved: number, uninvolved: number): CalcResult<number> {
  const bad = invalid({ involved: [involved, 0, 1e6], uninvolved: [uninvolved, 1e-9, 1e6] });
  if (bad) return fail(bad);
  return ok((involved / uninvolved) * 100);
}

export const TUG_FALL_RISK: CalcMeta = {
  id: 'tug_fall_risk',
  version: 1,
  outputUnit: 'flag',
  reference: 'Shumway-Cook 2000 (≥ 13.5 s, community-dwelling older adults)',
};
export function tugFallRisk(seconds: number): CalcResult<boolean> {
  const bad = invalid({ 'TUG time': [seconds, 1, 600] });
  if (bad) return fail(bad);
  return ok(seconds >= 13.5);
}

export const BERG_FALL_RISK: CalcMeta = {
  id: 'berg_fall_risk',
  version: 1,
  outputUnit: 'flag',
  reference: 'Berg Balance < 45/56',
};
export function bergFallRisk(score: number): CalcResult<boolean> {
  const bad = invalid({ 'Berg score': [score, 0, 56] });
  if (bad) return fail(bad);
  return ok(score < 45);
}
