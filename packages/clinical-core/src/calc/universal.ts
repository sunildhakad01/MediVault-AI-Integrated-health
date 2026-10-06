import { fail, invalid, isSex, ok, type CalcMeta, type CalcResult, type Sex } from './core.ts';

// Universal calculators — brief §8.2 "Universal".

export const BMI: CalcMeta = { id: 'bmi', version: 1, outputUnit: 'kg/m2', reference: 'WHO' };
export function bmi(weightKg: number, heightCm: number): CalcResult<number> {
  const bad = invalid({ weight: [weightKg, 0.5, 500], height: [heightCm, 30, 272] });
  if (bad) return fail(bad);
  const m = heightCm / 100;
  return ok(weightKg / (m * m));
}

export type BmiBandIn = 'underweight' | 'normal' | 'overweight' | 'obese';
export const BMI_BAND_IN: CalcMeta = {
  id: 'bmi_band_in',
  version: 1,
  outputUnit: 'band',
  reference: 'Misra A et al., JAPI 2009 consensus (Asian-Indian cut-offs)',
};
/** Shown on screen as "Asian-Indian cut-offs: overweight ≥ 23, obesity ≥ 25". */
export function bmiBandIn(bmiValue: number): CalcResult<BmiBandIn> {
  const bad = invalid({ BMI: [bmiValue, 5, 150] });
  if (bad) return fail(bad);
  if (bmiValue < 18) return ok('underweight');
  if (bmiValue < 23) return ok('normal');
  if (bmiValue < 25) return ok('overweight');
  return ok('obese');
}

export const BSA_MOSTELLER: CalcMeta = {
  id: 'bsa_mosteller',
  version: 1,
  outputUnit: 'm2',
  reference: 'Mosteller 1987',
};
export function bsaMosteller(heightCm: number, weightKg: number): CalcResult<number> {
  const bad = invalid({ height: [heightCm, 30, 272], weight: [weightKg, 0.5, 500] });
  if (bad) return fail(bad);
  return ok(Math.sqrt((heightCm * weightKg) / 3600));
}

export const MAP: CalcMeta = { id: 'map', version: 1, outputUnit: 'mm[Hg]', reference: 'DBP + (SBP − DBP)/3' };
export function meanArterialPressure(sbp: number, dbp: number): CalcResult<number> {
  const bad = invalid({ 'systolic pressure': [sbp, 40, 300], 'diastolic pressure': [dbp, 20, 200] });
  if (bad) return fail(bad);
  if (dbp >= sbp) return fail('diastolic pressure must be lower than systolic');
  return ok(dbp + (sbp - dbp) / 3);
}

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
function parseDate(s: string): [number, number, number] | null {
  const m = DATE.exec(s);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d ? [y, mo, d] : null;
}

export const AGE: CalcMeta = {
  id: 'age',
  version: 1,
  outputUnit: 'a;mo',
  reference: 'Completed years and months on the reference date',
};
/** Age in completed years and months on `onDate` (both YYYY-MM-DD); years;months drives psychometric norms. */
export function age(dob: string, onDate: string): CalcResult<{ years: number; months: number }> {
  const b = parseDate(dob);
  const t = parseDate(onDate);
  if (!b || !t) return fail('dates must be valid calendar dates (YYYY-MM-DD)');
  let months = (t[0] - b[0]) * 12 + (t[1] - b[1]);
  if (t[2] < b[2]) months -= 1;
  if (months < 0) return fail('date of birth is after the reference date');
  return ok({ years: Math.floor(months / 12), months: months % 12 });
}

export const EGFR_CKD_EPI_2021: CalcMeta = {
  id: 'egfr_ckd_epi_2021',
  version: 1,
  outputUnit: 'mL/min/{1.73_m2}',
  reference: 'Inker 2021 (CKD-EPI 2021, race-free)',
};
/** Serum creatinine in mg/dL; adults only (the equation is not validated below 18 years). */
export function egfrCkdEpi2021(scrMgDl: number, ageYears: number, sex: Sex): CalcResult<number> {
  const bad = invalid({ creatinine: [scrMgDl, 0.1, 20], age: [ageYears, 18, 120] });
  if (bad) return fail(bad);
  if (!isSex(sex)) return fail('sex is required (female or male)');
  const female = sex === 'female';
  const k = female ? 0.7 : 0.9;
  const a = female ? -0.241 : -0.302;
  const r = scrMgDl / k;
  return ok(142 * Math.min(r, 1) ** a * Math.max(r, 1) ** -1.2 * 0.9938 ** ageYears * (female ? 1.012 : 1));
}
