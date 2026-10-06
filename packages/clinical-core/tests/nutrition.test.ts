import { describe, expect, it } from 'vitest';
import { perCapitaOil, projectedWeeklyChange, KCAL_PER_KG } from '../src/calc/nutrition.ts';
import { checkPlan, blocking, minimumGoalWeight, type PlanCheckInput } from '../src/nutrition/safety.ts';
import { diffPlans, planProblems, orderedMeals, type DietPlanContent } from '../src/nutrition/plan.ts';
import { workspaceForSpecialty } from '../src/workspace/map.ts';
import { valueProblem } from '../src/fields/values.ts';
import { computeValues } from '../src/fields/computed.ts';
import { definitionProblems, evaluateObligations } from '../src/fields/obligations.ts';
import { NUTRITION_ENCOUNTER } from '../src/forms/nutrition.ts';
import { GENERAL_ENCOUNTER } from '../src/forms/general.ts';
import { currentForm } from '../src/forms/registry.ts';

describe('nutrition calculators (§8.2)', () => {
  it('per-capita oil: litres per month ÷ people ÷ 30 days, in mL', () => {
    expect(perCapitaOil(4, 4)).toEqual({ ok: true, value: expect.closeTo(33.333, 3) });
    expect(perCapitaOil(0, 3)).toEqual({ ok: true, value: 0 });
    expect(perCapitaOil(4, 0)).toEqual({ ok: false, reason: 'household size must be between 1 and 50' });
    expect(perCapitaOil(4, 2.5)).toEqual({ ok: false, reason: 'household size must be a whole number' });
    expect(perCapitaOil(Number.NaN, 2)).toEqual({ ok: false, reason: 'oil per month is missing' });
  });
  it('projected weekly change uses ≈ 7,700 kcal/kg', () => {
    expect(KCAL_PER_KG).toBe(7700);
    expect(projectedWeeklyChange(1500, 2200)).toEqual({ ok: true, value: expect.closeTo((-700 * 7) / 7700, 6) });
    expect(projectedWeeklyChange(2500, 2200)).toEqual({ ok: true, value: expect.closeTo((300 * 7) / 7700, 6) });
    expect(projectedWeeklyChange(1500, 50)).toEqual({ ok: false, reason: 'TDEE must be between 100 and 10000' });
  });
});

describe('diet-plan safety guards (§7.1 Zone 3)', () => {
  const base: PlanCheckInput = {
    sex: 'female',
    ageYears: 40,
    heightCm: 160,
    tdeeKcal: 2000,
    energyKcal: 1600,
    goalWeightKg: 55,
    floorOverrideReason: null,
    eatingConcern: false,
    eatingConcernDecision: null,
  };
  const rules = (p: Partial<PlanCheckInput>) => checkPlan({ ...base, ...p }).map((f) => [f.rule, f.severity]);

  it('a goal weight below BMI 18.5 is never accepted', () => {
    expect(minimumGoalWeight(160)).toBe(47.4);
    expect(rules({ goalWeightKg: 47.3 })).toEqual([['goal-below-bmi-18.5', 'block']]);
    expect(rules({ goalWeightKg: 47.4 })).toEqual([]);
    expect(rules({ heightCm: null, energyKcal: null })).toEqual([['goal-below-bmi-18.5', 'block']]);
    expect(rules({ goalWeightKg: null, energyKcal: null })).toEqual([]);
  });
  it('energy floors (1,200 F / 1,500 M) unless a supervised-programme reason is stated', () => {
    expect(rules({ energyKcal: 1150 })).toEqual([['energy-below-floor', 'block']]);
    expect(rules({ energyKcal: 1150, floorOverrideReason: 'Medically supervised VLCD programme' })).toEqual([]);
    expect(rules({ energyKcal: 1150, floorOverrideReason: 'too short' })).toEqual([['energy-below-floor', 'block']]);
    expect(rules({ sex: 'male', tdeeKcal: 2400, energyKcal: 1450 })).toEqual([['energy-below-floor', 'block']]);
  });
  it('the deficit is at most 1,000 kcal/day; above that the projected loss is also flagged', () => {
    expect(rules({ tdeeKcal: 2500, energyKcal: 1500 })).toEqual([]);
    expect(rules({ tdeeKcal: 2800, energyKcal: 1600 })).toEqual([
      ['deficit-above-1000', 'block'],
      ['weekly-loss-above-1kg', 'warn'],
    ]);
  });
  it('no energy deficit under 18 years', () => {
    expect(rules({ ageYears: 15, energyKcal: 1800 })).toEqual([['paediatric-deficit', 'block']]);
    // The adult floor does not apply to children; maintenance is allowed.
    expect(rules({ ageYears: 9, tdeeKcal: 1400, energyKcal: 1400 })).toEqual([]);
  });
  it('an eating-disorder concern locks deficit plans until a decision; referral keeps them locked', () => {
    expect(rules({ eatingConcern: true })).toEqual([['eating-concern-decision-required', 'block']]);
    expect(rules({ eatingConcern: true, eatingConcernDecision: 'REFER' })).toEqual([['eating-concern-refer', 'block']]);
    expect(rules({ eatingConcern: true, eatingConcernDecision: 'CONTINUE_WITH_RATIONALE' })).toEqual([]);
    // Not a deficit plan: the concern does not block maintenance.
    expect(rules({ eatingConcern: true, energyKcal: 2000 })).toEqual([]);
  });
  it('an energy target needs the anthropometry behind TDEE', () => {
    expect(rules({ tdeeKcal: null })).toEqual([['energy-needs-anthropometry', 'block']]);
    expect(rules({ sex: null })).toEqual([['energy-needs-anthropometry', 'block']]);
    expect(blocking(checkPlan({ ...base, tdeeKcal: 2800, energyKcal: 1600 }))).toHaveLength(1);
  });
});

describe('specialty → workspace (§7.0.1)', () => {
  it('maps the brief’s specialties; unmapped and psychiatry are GENERAL', () => {
    for (const [s, ws] of [
      ['Clinical Nutrition', 'NUTRITION'],
      ['Dietitian', 'NUTRITION'],
      ['Dietetics', 'NUTRITION'],
      ['Dermatology, Venereology & Leprosy', 'DERMATOLOGY'],
      ['Cosmetology', 'DERMATOLOGY'],
      ['Orthodontics', 'DENTISTRY'],
      ['Oral & Maxillofacial Surgery', 'DENTISTRY'],
      ['Clinical Psychology', 'PSYCHOLOGY'],
      ['Counselling Psychology', 'PSYCHOLOGY'],
      ['Mental Health Counselling', 'PSYCHOLOGY'],
      ['Psychiatry', 'GENERAL'],
      ['Sports Physiotherapy', 'PHYSIOTHERAPY'],
      ['Rehabilitation', 'PHYSIOTHERAPY'],
      ['Cardiology', 'GENERAL'],
      ['', 'GENERAL'],
    ] as const)
      expect(workspaceForSpecialty(s), s).toBe(ws);
    expect(workspaceForSpecialty(null)).toBe('GENERAL');
    expect(currentForm('NUTRITION')).toBe(NUTRITION_ENCOUNTER);
    expect(currentForm('CORE')).toBeNull();
  });
});

describe('diet plan content', () => {
  const plan = (over: Partial<DietPlanContent> = {}): DietPlanContent => ({
    pattern: 'JAIN',
    language: 'hi',
    targets: { energyKcal: 1600, proteinG: 60, fluidMl: 2500 },
    meals: [
      {
        slot: 'LUNCH',
        time: '13:00',
        items: [{ food: 'Phulka', portion: 2, unit: 'roti', alternatives: ['Jowar roti'] }],
      },
      { slot: 'BREAKFAST', time: '08:00', items: [{ food: 'Poha', portion: 1, unit: 'katori', gramsEquivalent: 150 }] },
    ],
    rules: [{ kind: 'RESTRICTION', text: 'No root vegetables' }],
    ...over,
  });
  it('accepts a valid plan; meals read in the order of the day', () => {
    expect(planProblems(plan())).toEqual([]);
    expect(orderedMeals(plan().meals).map((m) => m.slot)).toEqual(['BREAKFAST', 'LUNCH']);
  });
  it('reports every problem in reading order', () => {
    expect(
      planProblems({
        pattern: 'KETO' as never,
        language: 'fr' as never,
        targets: { energyKcal: 100, sugar: 3 } as never,
        meals: [
          { slot: 'LUNCH', time: '1pm', items: [] },
          {
            slot: 'LUNCH',
            items: [{ food: '', portion: 0, unit: 'plate' as never, gramsEquivalent: 0, alternatives: [''] }],
          },
          { slot: 'BRUNCH' as never, items: [{ food: 'x', portion: 1, unit: 'cup' }] },
        ],
        rules: [{ kind: 'OTHER' as never, text: 'x' }],
        exercise: '',
        followUpDate: 'next week',
      }),
    ).toEqual([
      'Choose the dietary pattern',
      'Choose the plan language',
      'energyKcal must be between 400 and 6000',
      'Unknown target sugar',
      'Meal 1: time must be HH:MM',
      'Meal 1: add at least one food',
      'Meal 2: lunch appears twice',
      'Meal 2, food 1: name the food',
      'Meal 2, food 1: portion must be more than 0 and at most 50',
      'Meal 2, food 1: choose a household unit',
      'Meal 2, food 1: grams must be between 1 and 5000',
      'Meal 2, food 1: alternatives must be up to 10 named foods',
      'Meal 3: choose when it is eaten',
      'Instruction 1: choose its kind and write it (up to 500 characters)',
      'Exercise recommendation is limited to 1000 characters',
      'Follow-up date must be YYYY-MM-DD',
    ]);
    expect(planProblems(plan({ meals: [] }))).toEqual(['Add at least one meal']);
  });
  it('diffs versions by target, by meal and by section', () => {
    const a = plan();
    const b = plan({
      targets: { energyKcal: 1500, proteinG: 60 },
      meals: [
        a.meals[0] as DietPlanContent['meals'][number],
        { slot: 'DINNER', items: [{ food: 'Khichdi', portion: 1, unit: 'bowl' }] },
      ],
      rules: [],
      exercise: 'Walk 30 minutes daily',
    });
    expect(diffPlans(a, b).map((c) => [c.path, c.kind])).toEqual([
      ['targets.energyKcal', 'changed'],
      ['targets.fluidMl', 'removed'],
      ['meal.BREAKFAST', 'removed'],
      ['meal.DINNER', 'added'],
      ['rules', 'removed'],
      ['exercise', 'added'],
    ]);
    expect(diffPlans(null, a).map((c) => c.path)).toEqual([
      'pattern',
      'targets.energyKcal',
      'targets.fluidMl',
      'targets.proteinG',
      'meal.BREAKFAST',
      'meal.LUNCH',
      'rules',
    ]);
    expect(diffPlans(a, a)).toEqual([]);
  });

  it('24-hour recall by meal', () => {
    const spec = { type: 'recall' } as const;
    expect(
      valueProblem(spec, { BREAKFAST: { time: '08:30', items: [{ food: 'Idli', quantity: 3, unit: 'piece' }] } }),
    ).toBeNull();
    expect(valueProblem(spec, [])).toBe('must be a recall by meal');
    expect(valueProblem(spec, {})).toBe('record at least one meal');
    expect(valueProblem(spec, { SUPPER: { items: [{ food: 'x' }] } })).toBe('SUPPER is not a meal of the day');
    expect(valueProblem(spec, { LUNCH: { items: [] } })).toBe('lunch: list what was eaten');
    expect(valueProblem(spec, { LUNCH: { time: '1pm', items: [{ food: 'x' }] } })).toBe('lunch: time must be HH:MM');
    expect(valueProblem(spec, { LUNCH: { items: [{ food: '' }] } })).toBe('lunch: name each food');
    expect(valueProblem(spec, { LUNCH: { items: [{ food: 'Rice', quantity: 0 }] } })).toBe(
      'lunch: quantity must be more than 0 and at most 50',
    );
    expect(valueProblem(spec, { LUNCH: { items: [{ food: 'Rice', unit: 'plate' }] } })).toBe(
      'lunch: choose a household unit',
    );
  });
});

describe('NUTRITION encounter form', () => {
  const ctx = (fields: Record<string, unknown>, patient: Record<string, unknown> = { ageYears: 40 }) => ({
    fields,
    actor: {},
    patient,
  });

  it('is well-formed; the first visit requires the 24-hour recall', () => {
    expect(definitionProblems(NUTRITION_ENCOUNTER)).toEqual([]);
    expect(evaluateObligations(NUTRITION_ENCOUNTER, ctx({ 'encounter.type': 'NEW' })).missing).toEqual([
      'core.complaint',
      'nutrition.goal',
      'vitals.weight',
      'nutrition.recall24h',
      'nutrition.dietPattern',
      'nutrition.foodDecisionMaker',
    ]);
    expect(evaluateObligations(NUTRITION_ENCOUNTER, ctx({ 'encounter.type': 'FOLLOW_UP' })).missing).not.toContain(
      'nutrition.recall24h',
    );
    expect(evaluateObligations(NUTRITION_ENCOUNTER, ctx({}, { ageYears: 12 })).hidden).toContain('nutrition.nrs2002');
  });
  it('weight loss requires the eating-concern checklist; a concern requires a decision; continuing requires a rationale', () => {
    const missing = (fields: Record<string, unknown>) =>
      evaluateObligations(NUTRITION_ENCOUNTER, ctx(fields)).missing.filter((id) =>
        id.startsWith('nutrition.eatingConcern'),
      );
    expect(missing({ 'nutrition.goal': ['maintenance'] })).toEqual([]);
    expect(missing({ 'nutrition.goal': ['weight_loss'] })).toEqual(['nutrition.eatingConcern']);
    expect(missing({ 'nutrition.goal': ['weight_loss'], 'nutrition.eatingConcern': ['NONE_IDENTIFIED'] })).toEqual([]);
    expect(
      missing({ 'nutrition.goal': ['weight_loss'], 'nutrition.eatingConcern': ['RESTRICTIVE_EATING_CONCERN'] }),
    ).toEqual(['nutrition.eatingConcernDecision']);
    expect(
      missing({
        'nutrition.goal': ['weight_loss'],
        'nutrition.eatingConcern': ['RESTRICTIVE_EATING_CONCERN'],
        'nutrition.eatingConcernDecision': 'CONTINUE_WITH_RATIONALE',
      }),
    ).toEqual(['nutrition.eatingConcernRationale']);
  });
  it('malnutrition suspected (NRS-2002 ≥ 3 or SGA B/C) requires GLIM', () => {
    const glim = (f: Record<string, unknown>) =>
      evaluateObligations(NUTRITION_ENCOUNTER, ctx(f)).missing.includes('nutrition.glim');
    expect(glim({ 'nutrition.nrs2002': 2 })).toBe(false);
    expect(glim({ 'nutrition.nrs2002': 3 })).toBe(true);
    expect(glim({ 'nutrition.sga': 'B' })).toBe(true);
  });
  it('computes every P2 value from the same inputs as §8.2', () => {
    const values = {
      'vitals.weight': 70,
      'vitals.height': 170,
      'nutrition.waist': 90,
      'nutrition.hip': 100,
      'nutrition.oilLitresPerMonth': 4,
      'nutrition.householdSize': 4,
      'nutrition.activityLevel': 'moderate',
    };
    const c = computeValues(NUTRITION_ENCOUNTER, values, { sex: 'male', ageYears: 40 });
    expect(Object.fromEntries(Object.entries(c).map(([k, v]) => [k, v.value]))).toEqual({
      'vitals.bmi': 24.2,
      'nutrition.whr': 0.9,
      'nutrition.oilPerCapita': 33,
      'nutrition.bmr': 1568, // 10·70 + 6.25·170 − 5·40 + 5 = 1567.5
      'nutrition.tdee': 2430, // 1567.5 × 1.55
      'nutrition.ibw': 65.9, // 50 + 2.3 × (66.93 − 60)
      'nutrition.proteinTarget': 58, // 0.83 × 70
      'nutrition.fluid': 2450, // 35 mL/kg, 18–55 y
    });
    expect(c['nutrition.tdee']?.inputs).toEqual({ bmrKcal: 1568, activity: 'moderate' });
    // BMI ≥ 30: adjusted body weight appears and protein uses it.
    const obese = computeValues(
      NUTRITION_ENCOUNTER,
      { 'vitals.weight': 100, 'vitals.height': 165 },
      { sex: 'female', ageYears: 50 },
    );
    expect(obese['nutrition.adjbw']?.value).toBe(74.1); // IBW 45.5 + 2.3 × (64.96 − 60) = 56.9; 56.9 + 0.4 × (100 − 56.9)
    expect(obese['nutrition.proteinTarget']?.inputs).toMatchObject({ basis: 'adjusted' });
    expect(
      computeValues(NUTRITION_ENCOUNTER, { 'vitals.weight': 20 }, { sex: 'male', ageYears: 6 })['nutrition.fluid'],
    ).toMatchObject({ value: 1500, calcId: 'fluid_paeds' });
    // Without patient facts only the facts-free values are computed.
    expect(Object.keys(computeValues(GENERAL_ENCOUNTER, { 'vitals.weight': 70, 'vitals.height': 170 }))).toEqual([
      'vitals.bmi',
    ]);
  });
});
