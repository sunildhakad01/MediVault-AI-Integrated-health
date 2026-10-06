import { describe, expect, it } from 'vitest';
import type { CalcResult } from '../src/calc/core.ts';
import {
  areaGrade,
  bsaPalm,
  bsaRuleOfNines,
  easi,
  ihs4,
  isotretinoinCumulative,
  masi,
  mmasi,
  napsi,
  pasi,
  phototherapyCumulative,
  salt,
  scorad,
  uas7,
  vasi,
} from '../src/calc/dermatology.ts';

// Golden values: brief §8.2 "Dermatology" (incl. maxima 72 / 72 / 103 required by §7.2).

const value = <T>(r: CalcResult<T>): T => {
  if (!r.ok) throw new Error(`expected a value, got: ${r.reason}`);
  return r.value;
};
const reason = (r: CalcResult<unknown>): string => {
  if (r.ok) throw new Error('expected no value');
  return r.reason;
};

const pasiRegion = (e: number, i: number, d: number, area: number) => ({
  erythema: e,
  induration: i,
  desquamation: d,
  area,
});
const easiRegion = (e: number, o: number, x: number, l: number, area: number) => ({
  erythema: e,
  oedema: o,
  excoriation: x,
  lichenification: l,
  area,
});

describe('area grade 0–6', () => {
  it('maps % involvement at every boundary', () => {
    const cases: Array<[number, number]> = [
      [0, 0],
      [0.5, 1],
      [9.9, 1],
      [10, 2],
      [29.9, 2],
      [30, 3],
      [49.9, 3],
      [50, 4],
      [69.9, 4],
      [70, 5],
      [89.9, 5],
      [90, 6],
      [100, 6],
    ];
    for (const [pct, g] of cases) expect(value(areaGrade(pct))).toBe(g);
    expect(reason(areaGrade(101))).toMatch(/area/);
  });
});

describe('PASI', () => {
  it('scores a sample, the maximum 72 and zero', () => {
    expect(
      value(
        pasi({
          head: pasiRegion(2, 1, 1, 2),
          upperLimbs: pasiRegion(3, 2, 2, 3),
          trunk: pasiRegion(1, 1, 0, 1),
          lowerLimbs: pasiRegion(4, 4, 4, 6),
        }),
      ),
    ).toBeCloseTo(34.4, 6);
    const max = pasiRegion(4, 4, 4, 6);
    expect(value(pasi({ head: max, upperLimbs: max, trunk: max, lowerLimbs: max }))).toBeCloseTo(72, 9);
    const zero = pasiRegion(0, 0, 0, 0);
    expect(value(pasi({ head: zero, upperLimbs: zero, trunk: zero, lowerLimbs: zero }))).toBe(0);
  });
  it('refuses missing regions and out-of-range grades', () => {
    expect(reason(pasi(undefined as never))).toMatch(/head erythema is missing/);
    expect(reason(pasi({ head: pasiRegion(5, 0, 0, 0) } as never))).toMatch(/head erythema/);
  });
});

describe('EASI', () => {
  it('uses the adult weights from age 8 and the child weights below', () => {
    const max = easiRegion(3, 3, 3, 3, 6);
    expect(value(easi(30, { head: max, upperLimbs: max, trunk: max, lowerLimbs: max }))).toBeCloseTo(72, 9);
    expect(value(easi(5, { head: max, upperLimbs: max, trunk: max, lowerLimbs: max }))).toBeCloseTo(72, 9);
    const sample = {
      head: easiRegion(1, 1, 1, 1, 2),
      upperLimbs: easiRegion(2, 2, 0, 1, 3),
      trunk: easiRegion(0, 0, 0, 0, 0),
      lowerLimbs: easiRegion(3, 3, 3, 3, 6),
    };
    expect(value(easi(7, sample))).toBeCloseTo(26.2, 6);
    expect(value(easi(8, sample))).toBeCloseTo(0.1 * 8 + 0.2 * 15 + 0.4 * 72, 6);
  });
  it('refuses a bad age or grade', () => {
    expect(reason(easi(-1, {} as never))).toMatch(/age/);
    expect(reason(easi(10, undefined as never))).toMatch(/head erythema is missing/);
  });
});

describe('SCORAD', () => {
  it('A/5 + 7B/2 + C with maximum 103', () => {
    expect(value(scorad({ bsaPercent: 40, intensity: [2, 2, 2, 2, 1, 1], itchVas: 6, sleeplessnessVas: 4 }))).toBe(53);
    expect(value(scorad({ bsaPercent: 100, intensity: [3, 3, 3, 3, 3, 3], itchVas: 10, sleeplessnessVas: 10 }))).toBe(
      103,
    );
    expect(value(scorad({ bsaPercent: 0, intensity: [0, 0, 0, 0, 0, 0], itchVas: 0, sleeplessnessVas: 0 }))).toBe(0);
  });
  it('requires six intensity items 0–3', () => {
    expect(reason(scorad({ bsaPercent: 10, intensity: [1, 1], itchVas: 1, sleeplessnessVas: 1 }))).toMatch(/six/);
    expect(reason(scorad({ bsaPercent: 10, intensity: 'x' as never, itchVas: 1, sleeplessnessVas: 1 }))).toMatch(/six/);
    expect(reason(scorad({ bsaPercent: 10, intensity: [1, 1, 1, 1, 1, 4], itchVas: 1, sleeplessnessVas: 1 }))).toMatch(
      /item 6/,
    );
    expect(reason(scorad({ bsaPercent: 10, intensity: [1, 1, 1, 1, 1, 1], itchVas: 11, sleeplessnessVas: 1 }))).toMatch(
      /itch/,
    );
  });
});

describe('BSA', () => {
  it('rule of nines and palm method', () => {
    expect(value(bsaRuleOfNines({ head: 1, anteriorTrunk: 0.5, perineum: 1 }))).toBe(19);
    expect(
      value(
        bsaRuleOfNines({
          head: 1,
          leftUpperLimb: 1,
          rightUpperLimb: 1,
          anteriorTrunk: 1,
          posteriorTrunk: 1,
          leftLowerLimb: 1,
          rightLowerLimb: 1,
          perineum: 1,
        }),
      ),
    ).toBe(100);
    expect(value(bsaRuleOfNines({}))).toBe(0);
    expect(reason(bsaRuleOfNines({ tail: 1 } as never))).toMatch(/unknown region/);
    expect(reason(bsaRuleOfNines({ head: 2 }))).toMatch(/head fraction/);
    expect(value(bsaPalm(3))).toBe(3);
    expect(reason(bsaPalm(-1))).toMatch(/palms/);
  });
});

describe('UAS7 and IHS4', () => {
  it('UAS7 over exactly seven days, max 42', () => {
    expect(value(uas7(Array.from({ length: 7 }, () => ({ wheals: 3, itch: 3 }))))).toBe(42);
    expect(value(uas7(Array.from({ length: 7 }, (_, i) => ({ wheals: i % 2, itch: 1 }))))).toBe(10);
    expect(reason(uas7([{ wheals: 1, itch: 1 }]))).toMatch(/seven/);
    expect(reason(uas7('x' as never))).toMatch(/seven/);
    expect(reason(uas7(Array.from({ length: 7 }, () => ({ wheals: 4, itch: 0 }))))).toMatch(/day 1 wheals/);
  });
  it('IHS4 bands (≤ 3 mild, 4–10 moderate, ≥ 11 severe)', () => {
    expect(value(ihs4(3, 0, 0))).toEqual({ score: 3, severity: 'mild' });
    expect(value(ihs4(2, 1, 0))).toEqual({ score: 4, severity: 'moderate' });
    expect(value(ihs4(2, 0, 2))).toEqual({ score: 10, severity: 'moderate' });
    expect(value(ihs4(1, 1, 2))).toEqual({ score: 11, severity: 'severe' });
    expect(reason(ihs4(-1, 0, 0))).toMatch(/nodules/);
  });
});

describe('alopecia, vitiligo, melasma, nails', () => {
  it('SALT', () => {
    expect(value(salt({ vertex: 50, right: 20, left: 10, posterior: 100 }))).toBeCloseTo(49.4, 9);
    expect(value(salt({ vertex: 100, right: 100, left: 100, posterior: 100 }))).toBeCloseTo(100, 9);
    expect(reason(salt(undefined as never))).toMatch(/vertex/);
  });
  it('VASI with the allowed depigmentation fractions only', () => {
    expect(
      value(
        vasi([
          { handUnits: 2, depigmentation: 0.5 },
          { handUnits: 4, depigmentation: 0.25 },
        ]),
      ),
    ).toBe(2);
    expect(value(vasi([{ handUnits: 1, depigmentation: 1 }]))).toBe(1);
    expect(reason(vasi([]))).toMatch(/at least one/);
    expect(reason(vasi('x' as never))).toMatch(/at least one/);
    expect(reason(vasi([{ handUnits: -1, depigmentation: 0 }]))).toMatch(/hand units/);
    expect(reason(vasi([{ handUnits: 1, depigmentation: 0.3 }]))).toMatch(/depigmentation/);
  });
  it('MASI (max 48) and mMASI (max 24)', () => {
    const r = (area: number, darkness: number, homogeneity: number) => ({ area, darkness, homogeneity });
    expect(
      value(masi({ forehead: r(3, 2, 2), rightMalar: r(2, 3, 1), leftMalar: r(2, 3, 1), chin: r(1, 1, 0) })),
    ).toBeCloseTo(8.5, 9);
    expect(
      value(masi({ forehead: r(6, 4, 4), rightMalar: r(6, 4, 4), leftMalar: r(6, 4, 4), chin: r(6, 4, 4) })),
    ).toBeCloseTo(48, 9);
    expect(reason(masi({ forehead: r(3, 2, 5) } as never))).toMatch(/forehead homogeneity/);
    const m = (area: number, darkness: number) => ({ area, darkness });
    expect(value(mmasi({ forehead: m(3, 2), rightMalar: m(2, 3), leftMalar: m(2, 3), chin: m(1, 1) }))).toBeCloseTo(
      5.5,
      9,
    );
    expect(value(mmasi({ forehead: m(6, 4), rightMalar: m(6, 4), leftMalar: m(6, 4), chin: m(6, 4) }))).toBeCloseTo(
      24,
      9,
    );
    expect(reason(mmasi(undefined as never))).toMatch(/forehead area/);
  });
  it('NAPSI per nail 0–8, 1–20 nails', () => {
    expect(value(napsi(Array.from({ length: 10 }, () => ({ matrix: 4, bed: 4 }))))).toBe(80);
    expect(value(napsi([{ matrix: 1, bed: 2 }]))).toBe(3);
    expect(reason(napsi([]))).toMatch(/between 1 and 20/);
    expect(reason(napsi(Array.from({ length: 21 }, () => ({ matrix: 0, bed: 0 }))))).toMatch(/between 1 and 20/);
    expect(reason(napsi('x' as never))).toMatch(/between 1 and 20/);
    expect(reason(napsi([{ matrix: 5, bed: 0 }]))).toMatch(/nail 1 matrix/);
  });
});

describe('cumulative doses', () => {
  it('isotretinoin mg and mg/kg with the information-only band', () => {
    expect(
      value(
        isotretinoinCumulative(
          [
            { dailyMg: 40, days: 150 },
            { dailyMg: 20, days: 60 },
          ],
          60,
        ),
      ),
    ).toEqual({ totalMg: 7200, mgPerKg: 120, referenceBandMgPerKg: [120, 150] });
    expect(reason(isotretinoinCumulative([], 60))).toMatch(/at least one/);
    expect(reason(isotretinoinCumulative('x' as never, 60))).toMatch(/at least one/);
    expect(reason(isotretinoinCumulative([{ dailyMg: 40, days: 10 }], 5))).toMatch(/weight/);
    expect(reason(isotretinoinCumulative([{ dailyMg: 400, days: 10 }], 60))).toMatch(/daily dose/);
  });
  it('phototherapy J/cm² across mixed units', () => {
    expect(
      value(
        phototherapyCumulative([
          { dose: 500, unit: 'mJ/cm2' },
          { dose: 1.5, unit: 'J/cm2' },
        ]),
      ),
    ).toBeCloseTo(2, 9);
    expect(value(phototherapyCumulative([{ dose: 2, unit: 'J/cm2' }]))).toBe(2);
    expect(reason(phototherapyCumulative([]))).toMatch(/at least one/);
    expect(reason(phototherapyCumulative('x' as never))).toMatch(/at least one/);
    expect(reason(phototherapyCumulative([{ dose: -1, unit: 'J/cm2' }]))).toMatch(/dose/);
    expect(reason(phototherapyCumulative([{ dose: 1, unit: 'W' as never }]))).toMatch(/unit/);
  });
});
