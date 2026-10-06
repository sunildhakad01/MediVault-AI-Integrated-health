import { fail, invalid, ok, sum, type CalcMeta, type CalcResult } from './core.ts';

// Dermatology scores — brief §8.2 "Dermatology". Inputs are the clinician's grades (or
// grades derived from the body map); scores are never edited by hand.

/** Area grade 0–6 from % of the region involved (PASI / EASI). */
export function areaGrade(percent: number): CalcResult<number> {
  const bad = invalid({ 'area %': [percent, 0, 100] });
  if (bad) return fail(bad);
  if (percent === 0) return ok(0);
  if (percent < 10) return ok(1);
  if (percent < 30) return ok(2);
  if (percent < 50) return ok(3);
  if (percent < 70) return ok(4);
  if (percent < 90) return ok(5);
  return ok(6);
}

type Four<T> = { head: T; upperLimbs: T; trunk: T; lowerLimbs: T };
const REGIONS = ['head', 'upperLimbs', 'trunk', 'lowerLimbs'] as const;

export const PASI: CalcMeta = {
  id: 'pasi',
  version: 1,
  outputUnit: '{score}',
  reference: 'Fredriksson & Pettersson 1978',
};
export function pasi(
  r: Four<{ erythema: number; induration: number; desquamation: number; area: number }>,
): CalcResult<number> {
  const weights: Four<number> = { head: 0.1, upperLimbs: 0.2, trunk: 0.3, lowerLimbs: 0.4 };
  let total = 0;
  for (const k of REGIONS) {
    const g = r?.[k];
    const bad = invalid({
      [`${k} erythema`]: [g?.erythema, 0, 4],
      [`${k} induration`]: [g?.induration, 0, 4],
      [`${k} desquamation`]: [g?.desquamation, 0, 4],
      [`${k} area`]: [g?.area, 0, 6],
    });
    if (bad) return fail(bad);
    total += weights[k] * (g.erythema + g.induration + g.desquamation) * g.area;
  }
  return ok(total);
}

export const EASI: CalcMeta = { id: 'easi', version: 1, outputUnit: '{score}', reference: 'Hanifin 2001 / HOME' };
export function easi(
  ageYears: number,
  r: Four<{ erythema: number; oedema: number; excoriation: number; lichenification: number; area: number }>,
): CalcResult<number> {
  const badAge = invalid({ age: [ageYears, 0, 120] });
  if (badAge) return fail(badAge);
  const weights: Four<number> =
    ageYears >= 8
      ? { head: 0.1, upperLimbs: 0.2, trunk: 0.3, lowerLimbs: 0.4 }
      : { head: 0.2, upperLimbs: 0.2, trunk: 0.3, lowerLimbs: 0.3 };
  let total = 0;
  for (const k of REGIONS) {
    const g = r?.[k];
    const bad = invalid({
      [`${k} erythema`]: [g?.erythema, 0, 3],
      [`${k} oedema/papulation`]: [g?.oedema, 0, 3],
      [`${k} excoriation`]: [g?.excoriation, 0, 3],
      [`${k} lichenification`]: [g?.lichenification, 0, 3],
      [`${k} area`]: [g?.area, 0, 6],
    });
    if (bad) return fail(bad);
    total += weights[k] * (g.erythema + g.oedema + g.excoriation + g.lichenification) * g.area;
  }
  return ok(total);
}

export const SCORAD: CalcMeta = { id: 'scorad', version: 1, outputUnit: '{score}', reference: 'ETFAD 1993' };
/** A = % BSA (rule of nines), B = six intensity items 0–3, C = itch + sleeplessness VAS 0–10 each. */
export function scorad(input: {
  bsaPercent: number;
  intensity: readonly number[];
  itchVas: number;
  sleeplessnessVas: number;
}): CalcResult<number> {
  const bad = invalid({
    'BSA %': [input.bsaPercent, 0, 100],
    itch: [input.itchVas, 0, 10],
    sleeplessness: [input.sleeplessnessVas, 0, 10],
  });
  if (bad) return fail(bad);
  if (!Array.isArray(input.intensity) || input.intensity.length !== 6) return fail('six intensity items are required');
  const badB = invalid(Object.fromEntries(input.intensity.map((v, i) => [`intensity item ${i + 1}`, [v, 0, 3]])));
  if (badB) return fail(badB);
  return ok(input.bsaPercent / 5 + (7 * sum(input.intensity)) / 2 + input.itchVas + input.sleeplessnessVas);
}

const NINES = {
  head: 9,
  leftUpperLimb: 9,
  rightUpperLimb: 9,
  anteriorTrunk: 18,
  posteriorTrunk: 18,
  leftLowerLimb: 18,
  rightLowerLimb: 18,
  perineum: 1,
} as const;
export type NinesRegion = keyof typeof NINES;

export const BSA_RULE_OF_NINES: CalcMeta = {
  id: 'bsa_rule_of_nines',
  version: 1,
  outputUnit: '%',
  reference: 'Rule of nines (adult)',
};
/** Fraction (0–1) of each region involved → % body surface area. */
export function bsaRuleOfNines(involved: Partial<Record<NinesRegion, number>>): CalcResult<number> {
  let total = 0;
  for (const [region, fraction] of Object.entries(involved)) {
    if (!Object.hasOwn(NINES, region)) return fail(`unknown region ${region}`);
    const bad = invalid({ [`${region} fraction`]: [fraction, 0, 1] });
    if (bad) return fail(bad);
    total += NINES[region as NinesRegion] * (fraction as number);
  }
  return ok(total);
}

export const BSA_PALM: CalcMeta = {
  id: 'bsa_palm',
  version: 1,
  outputUnit: '%',
  reference: 'Palm incl. fingers ≈ 1 % BSA',
};
export function bsaPalm(palms: number): CalcResult<number> {
  const bad = invalid({ palms: [palms, 0, 100] });
  if (bad) return fail(bad);
  return ok(palms);
}

export const UAS7: CalcMeta = {
  id: 'uas7',
  version: 1,
  outputUnit: '{score}',
  reference: 'UAS7 (wheals 0–3 + itch 0–3, 7 days)',
};
export function uas7(days: ReadonlyArray<{ wheals: number; itch: number }>): CalcResult<number> {
  if (!Array.isArray(days) || days.length !== 7) return fail('seven daily entries are required');
  let total = 0;
  for (const [i, d] of days.entries()) {
    const bad = invalid({ [`day ${i + 1} wheals`]: [d?.wheals, 0, 3], [`day ${i + 1} itch`]: [d?.itch, 0, 3] });
    if (bad) return fail(bad);
    total += d.wheals + d.itch;
  }
  return ok(total);
}

export const IHS4: CalcMeta = { id: 'ihs4', version: 1, outputUnit: '{score}', reference: 'Zouboulis 2017' };
export function ihs4(
  nodules: number,
  abscesses: number,
  drainingTunnels: number,
): CalcResult<{ score: number; severity: 'mild' | 'moderate' | 'severe' }> {
  const bad = invalid({
    nodules: [nodules, 0, 500],
    abscesses: [abscesses, 0, 500],
    'draining tunnels': [drainingTunnels, 0, 500],
  });
  if (bad) return fail(bad);
  const score = nodules + abscesses * 2 + drainingTunnels * 4;
  return ok({ score, severity: score <= 3 ? 'mild' : score <= 10 ? 'moderate' : 'severe' });
}

export const SALT: CalcMeta = { id: 'salt', version: 1, outputUnit: '%', reference: 'Olsen 2004' };
export function salt(lossPercent: {
  vertex: number;
  right: number;
  left: number;
  posterior: number;
}): CalcResult<number> {
  const bad = invalid({
    'vertex loss %': [lossPercent?.vertex, 0, 100],
    'right side loss %': [lossPercent?.right, 0, 100],
    'left side loss %': [lossPercent?.left, 0, 100],
    'posterior loss %': [lossPercent?.posterior, 0, 100],
  });
  if (bad) return fail(bad);
  return ok(
    0.4 * lossPercent.vertex + 0.18 * lossPercent.right + 0.18 * lossPercent.left + 0.24 * lossPercent.posterior,
  );
}

const VASI_FRACTIONS = [0, 0.1, 0.25, 0.5, 0.75, 0.9, 1] as const;
export const VASI: CalcMeta = { id: 'vasi', version: 1, outputUnit: '{score}', reference: 'Hamzavi 2004' };
export function vasi(regions: ReadonlyArray<{ handUnits: number; depigmentation: number }>): CalcResult<number> {
  if (!Array.isArray(regions) || regions.length === 0) return fail('at least one region is required');
  let total = 0;
  for (const [i, r] of regions.entries()) {
    const bad = invalid({ [`region ${i + 1} hand units`]: [r?.handUnits, 0, 100] });
    if (bad) return fail(bad);
    if (!(VASI_FRACTIONS as readonly number[]).includes(r.depigmentation)) {
      return fail(`region ${i + 1} depigmentation must be one of ${VASI_FRACTIONS.join(', ')}`);
    }
    total += r.handUnits * r.depigmentation;
  }
  return ok(total);
}

type MasiRegion = { area: number; darkness: number; homogeneity: number };
const MASI_REGIONS = [
  ['forehead', 0.3],
  ['rightMalar', 0.3],
  ['leftMalar', 0.3],
  ['chin', 0.1],
] as const;

function masiTotal(
  r: Readonly<Record<string, Partial<MasiRegion> | undefined>>,
  withHomogeneity: boolean,
): CalcResult<number> {
  let total = 0;
  for (const [k, w] of MASI_REGIONS) {
    const g = r?.[k];
    const bad = invalid({
      [`${k} area`]: [g?.area, 0, 6],
      [`${k} darkness`]: [g?.darkness, 0, 4],
      ...(withHomogeneity && { [`${k} homogeneity`]: [g?.homogeneity, 0, 4] }),
    });
    if (bad) return fail(bad);
    const v = g as MasiRegion;
    total += w * v.area * (v.darkness + (withHomogeneity ? v.homogeneity : 0));
  }
  return ok(total);
}

export const MASI: CalcMeta = { id: 'masi', version: 1, outputUnit: '{score}', reference: 'Kimbrough-Green 1994' };
export const masi = (r: { forehead: MasiRegion; rightMalar: MasiRegion; leftMalar: MasiRegion; chin: MasiRegion }) =>
  masiTotal(r, true);

export const MMASI: CalcMeta = { id: 'mmasi', version: 1, outputUnit: '{score}', reference: 'Pandya 2011' };
export const mmasi = (r: {
  forehead: Omit<MasiRegion, 'homogeneity'>;
  rightMalar: Omit<MasiRegion, 'homogeneity'>;
  leftMalar: Omit<MasiRegion, 'homogeneity'>;
  chin: Omit<MasiRegion, 'homogeneity'>;
}) => masiTotal(r, false);

export const NAPSI: CalcMeta = { id: 'napsi', version: 1, outputUnit: '{score}', reference: 'Rich & Scher 2003' };
/** Per nail: matrix quadrants 0–4 + bed quadrants 0–4 (0–8). */
export function napsi(nails: ReadonlyArray<{ matrix: number; bed: number }>): CalcResult<number> {
  if (!Array.isArray(nails) || nails.length === 0 || nails.length > 20)
    return fail('between 1 and 20 nails are required');
  let total = 0;
  for (const [i, n] of nails.entries()) {
    const bad = invalid({ [`nail ${i + 1} matrix`]: [n?.matrix, 0, 4], [`nail ${i + 1} bed`]: [n?.bed, 0, 4] });
    if (bad) return fail(bad);
    total += n.matrix + n.bed;
  }
  return ok(total);
}

export const ISOTRETINOIN_CUMULATIVE: CalcMeta = {
  id: 'isotretinoin_cumulative',
  version: 1,
  outputUnit: 'mg/kg',
  reference: 'Σ daily mg × days ÷ weight; reference band 120–150 mg/kg (information only)',
};
export function isotretinoinCumulative(
  courses: ReadonlyArray<{ dailyMg: number; days: number }>,
  weightKg: number,
): CalcResult<{ totalMg: number; mgPerKg: number; referenceBandMgPerKg: [number, number] }> {
  const badW = invalid({ weight: [weightKg, 10, 300] });
  if (badW) return fail(badW);
  if (!Array.isArray(courses) || courses.length === 0) return fail('at least one course is required');
  let totalMg = 0;
  for (const [i, c] of courses.entries()) {
    const bad = invalid({
      [`course ${i + 1} daily dose`]: [c?.dailyMg, 0, 200],
      [`course ${i + 1} days`]: [c?.days, 0, 3650],
    });
    if (bad) return fail(bad);
    totalMg += c.dailyMg * c.days;
  }
  return ok({ totalMg, mgPerKg: totalMg / weightKg, referenceBandMgPerKg: [120, 150] });
}

export const PHOTOTHERAPY_CUMULATIVE: CalcMeta = {
  id: 'phototherapy_cumulative',
  version: 1,
  outputUnit: 'J/cm2',
  reference: 'Σ session dose',
};
export function phototherapyCumulative(
  sessions: ReadonlyArray<{ dose: number; unit: 'mJ/cm2' | 'J/cm2' }>,
): CalcResult<number> {
  if (!Array.isArray(sessions) || sessions.length === 0) return fail('at least one session is required');
  let total = 0;
  for (const [i, s] of sessions.entries()) {
    const bad = invalid({ [`session ${i + 1} dose`]: [s?.dose, 0, 100000] });
    if (bad) return fail(bad);
    if (s.unit === 'J/cm2') total += s.dose;
    else if (s.unit === 'mJ/cm2') total += s.dose / 1000;
    else return fail(`session ${i + 1} unit must be mJ/cm2 or J/cm2`);
  }
  return ok(total);
}
