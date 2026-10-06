import { describe, expect, it } from 'vitest';
import {
  age,
  bmi,
  bmiBandIn,
  bsaMosteller,
  egfrCkdEpi2021,
  meanArterialPressure,
  invalid,
  invalidItems,
  isSex,
  sum,
  type CalcResult,
} from '../src/calc/index.ts';
import {
  adjustedBodyWeight,
  bmrMsj,
  fluidAdult,
  fluidPaeds,
  ibwDevine,
  macroGrams,
  NUTRITION_SAFETY,
  proteinTarget,
  tdee,
  waistRiskIn,
  weightChangePct,
  whr,
} from '../src/calc/nutrition.ts';

// Golden values: brief §8.2, computed independently (Python) from the formulas listed there.

const value = <T>(r: CalcResult<T>): T => {
  if (!r.ok) throw new Error(`expected a value, got: ${r.reason}`);
  return r.value;
};
const reason = (r: CalcResult<unknown>): string => {
  if (r.ok) throw new Error('expected no value');
  return r.reason;
};

describe('core helpers', () => {
  it('reports missing and out-of-range inputs, else null', () => {
    expect(invalid({ x: [undefined, 0, 1] })).toBe('x is missing');
    expect(invalid({ x: [Number.NaN, 0, 1] })).toBe('x is missing');
    expect(invalid({ x: [2, 0, 1] })).toBe('x must be between 0 and 1');
    expect(invalid({ x: [0.5, 0, 1] })).toBeNull();
  });
  it('checks item lists', () => {
    expect(invalidItems('nope', 2, 0, 3)).toMatch(/exactly 2/);
    expect(invalidItems([1], 2, 0, 3)).toMatch(/exactly 2/);
    expect(invalidItems([1, 1.5], 2, 0, 3)).toMatch(/item 2/);
    expect(invalidItems([1, 4], 2, 0, 3)).toMatch(/item 2/);
    expect(invalidItems([1, 3], 2, 0, 3)).toBeNull();
    expect(sum([1, 2, 3])).toBe(6);
    expect(isSex('female')).toBe(true);
    expect(isSex('x')).toBe(false);
  });
});

describe('universal', () => {
  it('bmi', () => {
    expect(value(bmi(70, 175))).toBeCloseTo(22.857, 3);
    expect(value(bmi(50, 160))).toBeCloseTo(19.531, 3);
    expect(value(bmi(100, 170))).toBeCloseTo(34.602, 3);
    expect(reason(bmi(70, 0))).toMatch(/height/);
  });
  it('Asian-Indian BMI bands at their boundaries', () => {
    expect(value(bmiBandIn(17.99))).toBe('underweight');
    expect(value(bmiBandIn(18))).toBe('normal');
    expect(value(bmiBandIn(22.99))).toBe('normal');
    expect(value(bmiBandIn(23))).toBe('overweight');
    expect(value(bmiBandIn(24.99))).toBe('overweight');
    expect(value(bmiBandIn(25))).toBe('obese');
    expect(reason(bmiBandIn(Number.NaN))).toMatch(/missing/);
  });
  it('bsa Mosteller', () => {
    expect(value(bsaMosteller(170, 70))).toBeCloseTo(1.8181, 4);
    expect(value(bsaMosteller(150, 45))).toBeCloseTo(1.3693, 4);
    expect(reason(bsaMosteller(170, -1))).toMatch(/weight/);
  });
  it('mean arterial pressure', () => {
    expect(value(meanArterialPressure(120, 80))).toBeCloseTo(93.333, 3);
    expect(value(meanArterialPressure(90, 60))).toBe(70);
    expect(reason(meanArterialPressure(80, 80))).toMatch(/lower than systolic/);
    expect(reason(meanArterialPressure(500, 80))).toMatch(/systolic/);
  });
  it('age in completed years and months', () => {
    expect(value(age('1990-02-15', '2026-02-14'))).toEqual({ years: 35, months: 11 });
    expect(value(age('1990-02-15', '2026-02-15'))).toEqual({ years: 36, months: 0 });
    expect(value(age('2024-02-29', '2025-02-28'))).toEqual({ years: 0, months: 11 });
    expect(reason(age('2026-01-01', '2025-01-01'))).toMatch(/after/);
    expect(reason(age('2023-02-30', '2025-01-01'))).toMatch(/valid calendar/);
    expect(reason(age('15/02/1990', '2025-01-01'))).toMatch(/valid calendar/);
  });
  it('eGFR CKD-EPI 2021', () => {
    expect(value(egfrCkdEpi2021(0.8, 50, 'female'))).toBeCloseTo(89.707, 2);
    expect(value(egfrCkdEpi2021(1.2, 60, 'male'))).toBeCloseTo(69.231, 2);
    expect(value(egfrCkdEpi2021(0.5, 30, 'male'))).toBeCloseTo(140.718, 2);
    expect(value(egfrCkdEpi2021(2.5, 75, 'female'))).toBeCloseTo(19.565, 2);
    expect(reason(egfrCkdEpi2021(1, 16, 'male'))).toMatch(/age/);
    expect(reason(egfrCkdEpi2021(1, 40, 'x' as never))).toMatch(/sex/);
  });
});

describe('nutrition', () => {
  it('waist risk (≥ 90 men, ≥ 80 women)', () => {
    expect(value(waistRiskIn(90, 'male'))).toBe(true);
    expect(value(waistRiskIn(89.9, 'male'))).toBe(false);
    expect(value(waistRiskIn(80, 'female'))).toBe(true);
    expect(reason(waistRiskIn(10, 'male'))).toMatch(/waist/);
    expect(reason(waistRiskIn(85, '' as never))).toMatch(/sex/);
  });
  it('waist-hip ratio flags (≥ 0.90 men, ≥ 0.85 women)', () => {
    expect(value(whr(90, 100, 'male'))).toEqual({ ratio: 0.9, flagged: true });
    expect(value(whr(85, 100, 'female')).flagged).toBe(true);
    expect(value(whr(84, 100, 'female')).flagged).toBe(false);
    expect(reason(whr(90, 0, 'male'))).toMatch(/hip/);
    expect(reason(whr(90, 100, null as never))).toMatch(/sex/);
  });
  it('Mifflin-St Jeor BMR and TDEE', () => {
    expect(value(bmrMsj(70, 175, 30, 'male'))).toBe(1648.75);
    expect(value(bmrMsj(60, 160, 40, 'female'))).toBe(1239);
    expect(reason(bmrMsj(70, 175, 200, 'male'))).toMatch(/age/);
    expect(reason(bmrMsj(70, 175, 30, 'x' as never))).toMatch(/sex/);
    expect(value(tdee(1648.75, 'sedentary'))).toBeCloseTo(1978.5, 6);
    expect(value(tdee(1000, 'extra_active'))).toBeCloseTo(1900, 6);
    expect(reason(tdee(1000, 'couch' as never))).toMatch(/activity/);
    expect(reason(tdee(50, 'light'))).toMatch(/BMR/);
  });
  it('Devine IBW (null below 152.4 cm) and adjusted body weight', () => {
    expect(value(ibwDevine(180, 'male'))).toBeCloseTo(74.992, 3);
    expect(value(ibwDevine(165, 'female'))).toBeCloseTo(56.909, 3);
    expect(value(ibwDevine(152.4, 'male'))).toBeCloseTo(50, 6);
    expect(reason(ibwDevine(150, 'male'))).toMatch(/not validated/);
    expect(reason(ibwDevine(0, 'male'))).toMatch(/height/);
    expect(reason(ibwDevine(170, 'x' as never))).toMatch(/sex/);
    expect(value(adjustedBodyWeight(65.937, 110))).toBeCloseTo(83.562, 3);
    expect(reason(adjustedBodyWeight(5, 110))).toMatch(/ideal/);
  });
  it('protein target: actual weight, or adjusted weight when BMI ≥ 30', () => {
    expect(value(proteinTarget({ weightKg: 70, heightCm: 175, sex: 'male' }))).toEqual({
      grams: 0.83 * 70,
      basis: 'actual',
      basisKg: 70,
    });
    const obese = value(proteinTarget({ weightKg: 110, heightCm: 170, sex: 'male' }));
    expect(obese.basis).toBe('adjusted');
    expect(obese.grams).toBeCloseTo(69.357, 3);
    expect(value(proteinTarget({ weightKg: 70, heightCm: 175, sex: 'male', gPerKg: 1.2 })).grams).toBeCloseTo(84, 6);
    expect(reason(proteinTarget({ weightKg: 70, heightCm: 175, sex: 'male', gPerKg: 3 }))).toMatch(/g\/kg/);
    expect(reason(proteinTarget({ weightKg: 70, heightCm: 0, sex: 'male' }))).toMatch(/height/);
    expect(reason(proteinTarget({ weightKg: 80, heightCm: 150, sex: 'female' }))).toMatch(
      /adjusted body weight unavailable/,
    );
  });
  it('fluid: adult by age band, paediatric Holliday-Segar', () => {
    expect(value(fluidAdult(70, 55))).toBe(2450);
    expect(value(fluidAdult(70, 56))).toBe(2100);
    expect(value(fluidAdult(70, 66))).toBe(1750);
    expect(reason(fluidAdult(70, 17))).toMatch(/age/);
    expect(value(fluidPaeds(8))).toBe(800);
    expect(value(fluidPaeds(15))).toBe(1250);
    expect(value(fluidPaeds(30))).toBe(1700);
    expect(reason(fluidPaeds(0))).toMatch(/weight/);
  });
  it('weight change and the GLIM loss criterion', () => {
    const five = value(weightChangePct(57, 60, 6));
    expect(five.pct).toBeCloseTo(-5, 9);
    expect(five.glimLoss).toBe(false); // exactly 5 % is not > 5 %
    expect(value(weightChangePct(56.9, 60, 6)).glimLoss).toBe(true);
    expect(value(weightChangePct(53.9, 60, 7)).glimLoss).toBe(true);
    expect(value(weightChangePct(55, 60, 7)).glimLoss).toBe(false);
    expect(value(weightChangePct(66, 60, 3)).pct).toBeCloseTo(10, 6);
    expect(reason(weightChangePct(60, 0, 3))).toMatch(/reference/);
  });
  it('macronutrient grams', () => {
    expect(value(macroGrams(2000, 50, 'carbohydrate'))).toBe(250);
    expect(value(macroGrams(2000, 20, 'protein'))).toBe(100);
    expect(value(macroGrams(1800, 30, 'fat'))).toBe(60);
    expect(reason(macroGrams(2000, 120, 'fat'))).toMatch(/percent/);
    expect(reason(macroGrams(2000, 20, 'alcohol' as never))).toMatch(/macronutrient/);
  });
  it('safety constants are exactly the brief values', () => {
    expect(NUTRITION_SAFETY).toEqual({
      minGoalBmi: 18.5,
      energyFloorKcal: { female: 1200, male: 1500 },
      maxDeficitKcal: 1000,
      weeklyLossFlagKg: 1,
    });
  });
});
