import { bmi } from './universal.ts';
import { fail, invalid, isSex, ok, type CalcMeta, type CalcResult, type Sex } from './core.ts';

// Nutrition calculators and safety constants — brief §8.2 "Nutrition".

/** Safety constants (brief §8.2 / §7.1 Zone 3). */
export const NUTRITION_SAFETY = {
  minGoalBmi: 18.5,
  energyFloorKcal: { female: 1200, male: 1500 },
  maxDeficitKcal: 1000,
  weeklyLossFlagKg: 1,
} as const;

export const WAIST_RISK_IN: CalcMeta = { id: 'waist_risk_in', version: 1, outputUnit: 'flag', reference: 'Misra 2009' };
export function waistRiskIn(waistCm: number, sex: Sex): CalcResult<boolean> {
  const bad = invalid({ waist: [waistCm, 30, 250] });
  if (bad) return fail(bad);
  if (!isSex(sex)) return fail('sex is required (female or male)');
  return ok(waistCm >= (sex === 'male' ? 90 : 80));
}

export const WHR: CalcMeta = { id: 'whr', version: 1, outputUnit: '1', reference: 'WHO 2008 expert consultation' };
export function whr(waistCm: number, hipCm: number, sex: Sex): CalcResult<{ ratio: number; flagged: boolean }> {
  const bad = invalid({ waist: [waistCm, 30, 250], hip: [hipCm, 30, 250] });
  if (bad) return fail(bad);
  if (!isSex(sex)) return fail('sex is required (female or male)');
  const ratio = waistCm / hipCm;
  return ok({ ratio, flagged: ratio >= (sex === 'male' ? 0.9 : 0.85) });
}

export const BMR_MSJ: CalcMeta = { id: 'bmr_msj', version: 1, outputUnit: 'kcal/d', reference: 'Mifflin 1990' };
export function bmrMsj(weightKg: number, heightCm: number, ageYears: number, sex: Sex): CalcResult<number> {
  const bad = invalid({ weight: [weightKg, 0.5, 500], height: [heightCm, 30, 272], age: [ageYears, 0, 120] });
  if (bad) return fail(bad);
  if (!isSex(sex)) return fail('sex is required (female or male)');
  return ok(10 * weightKg + 6.25 * heightCm - 5 * ageYears + (sex === 'male' ? 5 : -161));
}

export const ACTIVITY_FACTORS = {
  sedentary: 1.2,
  light: 1.375,
  moderate: 1.55,
  very_active: 1.725,
  extra_active: 1.9,
} as const;
export type ActivityLevel = keyof typeof ACTIVITY_FACTORS;

export const TDEE: CalcMeta = { id: 'tdee', version: 1, outputUnit: 'kcal/d', reference: 'BMR × activity factor' };
export function tdee(bmrKcal: number, activity: ActivityLevel): CalcResult<number> {
  const bad = invalid({ BMR: [bmrKcal, 100, 10000] });
  if (bad) return fail(bad);
  if (!Object.hasOwn(ACTIVITY_FACTORS, activity)) return fail('activity level is required');
  return ok(bmrKcal * ACTIVITY_FACTORS[activity]);
}

export const IBW_DEVINE: CalcMeta = { id: 'ibw_devine', version: 1, outputUnit: 'kg', reference: 'Devine 1974' };
export function ibwDevine(heightCm: number, sex: Sex): CalcResult<number> {
  const bad = invalid({ height: [heightCm, 30, 272] });
  if (bad) return fail(bad);
  if (!isSex(sex)) return fail('sex is required (female or male)');
  if (heightCm < 152.4) return fail('formula not validated below 152.4 cm');
  return ok((sex === 'male' ? 50 : 45.5) + 2.3 * (heightCm / 2.54 - 60));
}

export const ADJBW: CalcMeta = { id: 'adjbw', version: 1, outputUnit: 'kg', reference: 'IBW + 0.4 × (actual − IBW)' };
export function adjustedBodyWeight(ibwKg: number, actualKg: number): CalcResult<number> {
  const bad = invalid({ 'ideal body weight': [ibwKg, 10, 200], 'actual weight': [actualKg, 0.5, 500] });
  if (bad) return fail(bad);
  return ok(ibwKg + 0.4 * (actualKg - ibwKg));
}

export const PROTEIN_TARGET: CalcMeta = {
  id: 'protein_target',
  version: 1,
  outputUnit: 'g/d',
  reference: 'ICMR-NIN 2020 (0.83 g/kg/day default)',
};
/** Protein target on actual weight, or adjusted body weight when BMI ≥ 30. */
export function proteinTarget(input: {
  weightKg: number;
  heightCm: number;
  sex: Sex;
  gPerKg?: number;
}): CalcResult<{ grams: number; basis: 'actual' | 'adjusted'; basisKg: number }> {
  const gPerKg = input.gPerKg ?? 0.83;
  const bad = invalid({ 'g/kg': [gPerKg, 0.6, 2] });
  if (bad) return fail(bad);
  const b = bmi(input.weightKg, input.heightCm);
  if (!b.ok) return b;
  if (b.value < 30) return ok({ grams: gPerKg * input.weightKg, basis: 'actual', basisKg: input.weightKg });
  const ibw = ibwDevine(input.heightCm, input.sex);
  if (!ibw.ok) return fail(`adjusted body weight unavailable: ${ibw.reason}`);
  // Same formula as adjustedBodyWeight(); inputs are already validated here.
  const adj = ibw.value + 0.4 * (input.weightKg - ibw.value);
  return ok({ grams: gPerKg * adj, basis: 'adjusted', basisKg: adj });
}

export const FLUID_ADULT: CalcMeta = {
  id: 'fluid_adult',
  version: 1,
  outputUnit: 'mL/d',
  reference: '35/30/25 mL/kg by age band',
};
export function fluidAdult(weightKg: number, ageYears: number): CalcResult<number> {
  const bad = invalid({ weight: [weightKg, 20, 500], age: [ageYears, 18, 120] });
  if (bad) return fail(bad);
  const perKg = ageYears <= 55 ? 35 : ageYears <= 65 ? 30 : 25;
  return ok(perKg * weightKg);
}

export const FLUID_PAEDS: CalcMeta = { id: 'fluid_paeds', version: 1, outputUnit: 'mL/d', reference: 'Holliday-Segar' };
export function fluidPaeds(weightKg: number): CalcResult<number> {
  const bad = invalid({ weight: [weightKg, 0.5, 120] });
  if (bad) return fail(bad);
  const first = Math.min(weightKg, 10) * 100;
  const second = Math.min(Math.max(weightKg - 10, 0), 10) * 50;
  const rest = Math.max(weightKg - 20, 0) * 20;
  return ok(first + second + rest);
}

export const WEIGHT_CHANGE_PCT: CalcMeta = {
  id: 'weight_change_pct',
  version: 1,
  outputUnit: '%',
  reference: 'GLIM: > 5 % within 6 months or > 10 % beyond 6 months',
};
/** Positive = gain. `glimLoss` flags the GLIM weight-loss criterion. */
export function weightChangePct(
  currentKg: number,
  referenceKg: number,
  intervalMonths: number,
): CalcResult<{ pct: number; glimLoss: boolean }> {
  const bad = invalid({
    'current weight': [currentKg, 0.5, 500],
    'reference weight': [referenceKg, 0.5, 500],
    interval: [intervalMonths, 0, 600],
  });
  if (bad) return fail(bad);
  const pct = ((currentKg - referenceKg) / referenceKg) * 100;
  const loss = -pct;
  return ok({ pct, glimLoss: intervalMonths <= 6 ? loss > 5 : loss > 10 });
}

export const MACRO_GRAMS: CalcMeta = {
  id: 'macro_grams',
  version: 1,
  outputUnit: 'g/d',
  reference: '4 kcal/g carbohydrate & protein, 9 kcal/g fat',
};
export function macroGrams(
  kcal: number,
  percent: number,
  macro: 'carbohydrate' | 'protein' | 'fat',
): CalcResult<number> {
  const bad = invalid({ energy: [kcal, 0, 10000], percent: [percent, 0, 100] });
  if (bad) return fail(bad);
  const kcalPerGram = { carbohydrate: 4, protein: 4, fat: 9 }[macro];
  if (kcalPerGram === undefined) return fail('macronutrient must be carbohydrate, protein or fat');
  return ok((kcal * percent) / 100 / kcalPerGram);
}

export const PER_CAPITA_OIL: CalcMeta = {
  id: 'per_capita_oil',
  version: 1,
  outputUnit: 'mL/d',
  reference: 'Household oil per month ÷ household size ÷ 30 days',
};
/** Household cooking oil per person per day (a month is taken as 30 days). */
export function perCapitaOil(litresPerMonth: number, householdSize: number): CalcResult<number> {
  const bad = invalid({ 'oil per month': [litresPerMonth, 0, 100], 'household size': [householdSize, 1, 50] });
  if (bad) return fail(bad);
  if (!Number.isInteger(householdSize)) return fail('household size must be a whole number');
  return ok((litresPerMonth * 1000) / householdSize / 30);
}

/** Energy per kg of body-weight change used for projections (an approximation, shown as such). */
export const KCAL_PER_KG = 7700;
export const PROJECTED_WEEKLY_CHANGE: CalcMeta = {
  id: 'projected_weekly_change',
  version: 1,
  outputUnit: 'kg/wk',
  reference: '≈ 7,700 kcal per kg of body-weight change (Wishnofsky 1958; approximation)',
};
/** Projected weekly weight change from a daily energy target versus TDEE (negative = loss). */
export function projectedWeeklyChange(targetKcal: number, tdeeKcal: number): CalcResult<number> {
  const bad = invalid({ 'energy target': [targetKcal, 0, 10000], TDEE: [tdeeKcal, 100, 10000] });
  if (bad) return fail(bad);
  return ok(((targetKcal - tdeeKcal) * 7) / KCAL_PER_KG);
}
