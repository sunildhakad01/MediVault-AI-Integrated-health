import { NUTRITION_SAFETY, projectedWeeklyChange } from '../calc/nutrition.ts';
import type { Sex } from '../calc/core.ts';

// Diet-plan safety guards (brief §7.1 "Safety (Zone 3)", §8.2 safety constants). Pure: the API
// refuses to publish a plan that fails a `block` finding; the screen shows the same findings.

export interface PlanFinding {
  rule:
    | 'goal-below-bmi-18.5'
    | 'energy-below-floor'
    | 'deficit-above-1000'
    | 'paediatric-deficit'
    | 'eating-concern-decision-required'
    | 'eating-concern-refer'
    | 'weekly-loss-above-1kg'
    | 'energy-needs-anthropometry';
  severity: 'block' | 'warn';
  message: string;
}

export interface PlanCheckInput {
  sex: Sex | null;
  ageYears: number | null;
  heightCm: number | null;
  /** From the latest anthropometry and activity level; null when not computable. */
  tdeeKcal: number | null;
  energyKcal: number | null;
  goalWeightKg: number | null;
  /** A clinician's reason for a target below the adult floor (medically supervised programme). */
  floorOverrideReason: string | null;
  /** Any eating-disorder concern recorded in the latest assessment. */
  eatingConcern: boolean;
  /** The clinician's decision after a concern. */
  eatingConcernDecision: 'REFER' | 'CONTINUE_WITH_RATIONALE' | null;
}

export const OVERRIDE_REASON_MIN = 15;

/** The lowest goal weight that keeps BMI at 18.5 for this height (kg, one decimal, rounded up). */
export function minimumGoalWeight(heightCm: number): number {
  const m = heightCm / 100;
  return Math.ceil(NUTRITION_SAFETY.minGoalBmi * m * m * 10) / 10;
}

export function checkPlan(p: PlanCheckInput): PlanFinding[] {
  const out: PlanFinding[] = [];
  if (p.goalWeightKg !== null) {
    if (p.heightCm === null)
      out.push({ rule: 'goal-below-bmi-18.5', severity: 'block', message: 'A goal weight needs a recorded height' });
    else if (p.goalWeightKg < minimumGoalWeight(p.heightCm))
      out.push({
        rule: 'goal-below-bmi-18.5',
        severity: 'block',
        message: `A goal weight below BMI 18.5 is not accepted (minimum ${minimumGoalWeight(p.heightCm)} kg)`,
      });
  }
  if (p.energyKcal === null) return out;
  if (p.tdeeKcal === null || p.sex === null || p.ageYears === null) {
    out.push({
      rule: 'energy-needs-anthropometry',
      severity: 'block',
      message: 'An energy target needs current weight, height, age, sex and activity level',
    });
    return out;
  }
  const deficit = p.tdeeKcal - p.energyKcal;
  const child = p.ageYears < 18;
  if (child && deficit > 0)
    out.push({
      rule: 'paediatric-deficit',
      severity: 'block',
      message: 'Weight-loss (energy deficit) plans are disabled under 18 years',
    });
  if (deficit > NUTRITION_SAFETY.maxDeficitKcal)
    out.push({
      rule: 'deficit-above-1000',
      severity: 'block',
      message: `The planned deficit is ${Math.round(deficit)} kcal/day; the maximum is ${NUTRITION_SAFETY.maxDeficitKcal}`,
    });
  const floor = NUTRITION_SAFETY.energyFloorKcal[p.sex];
  if (!child && p.energyKcal < floor && (p.floorOverrideReason ?? '').trim().length < OVERRIDE_REASON_MIN)
    out.push({
      rule: 'energy-below-floor',
      severity: 'block',
      message: `Below the ${floor} kcal/day floor — only for a medically supervised programme, with a stated reason`,
    });
  if (deficit > 0 && p.eatingConcern) {
    if (p.eatingConcernDecision === null)
      out.push({
        rule: 'eating-concern-decision-required',
        severity: 'block',
        message:
          'An eating-disorder concern is recorded: record the referral decision before any plan with an energy deficit',
      });
    else if (p.eatingConcernDecision === 'REFER')
      out.push({
        rule: 'eating-concern-refer',
        severity: 'block',
        message: 'The patient was referred for an eating-disorder assessment: an energy deficit is not planned',
      });
  }
  const weekly = projectedWeeklyChange(p.energyKcal, p.tdeeKcal);
  if (weekly.ok && -weekly.value > NUTRITION_SAFETY.weeklyLossFlagKg)
    out.push({
      rule: 'weekly-loss-above-1kg',
      severity: 'warn',
      message: `Projected loss ≈ ${(-weekly.value).toFixed(1)} kg/week (approximation) — above 1 kg/week`,
    });
  return out;
}

export const blocking = (f: readonly PlanFinding[]) => f.filter((x) => x.severity === 'block');
