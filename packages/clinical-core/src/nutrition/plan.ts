// Diet plan content (brief §7.1 "Diet Plan Builder"): a daily schedule of meals with foods in
// household units and alternatives, plan-level targets, and rules (restrictions,
// substitutions, supplements, behavioural instructions). Validation is shared by the plan
// builder and the API.

export const MEAL_SLOTS = [
  'EARLY_MORNING',
  'BREAKFAST',
  'MID_MORNING',
  'LUNCH',
  'EVENING',
  'DINNER',
  'BEDTIME',
] as const;
export type MealSlot = (typeof MEAL_SLOTS)[number];
export const HOUSEHOLD_UNITS = [
  'roti',
  'katori',
  'glass',
  'cup',
  'teaspoon',
  'tablespoon',
  'bowl',
  'piece',
  'handful',
] as const;
export type HouseholdUnit = (typeof HOUSEHOLD_UNITS)[number];
export const DIET_PATTERNS = ['VEGETARIAN', 'VEGAN', 'JAIN', 'EGGETARIAN', 'NON_VEGETARIAN'] as const;
export type DietPattern = (typeof DIET_PATTERNS)[number];
export const RULE_KINDS = ['RESTRICTION', 'SUBSTITUTION', 'SUPPLEMENT', 'BEHAVIOURAL'] as const;
export type RuleKind = (typeof RULE_KINDS)[number];

export interface MealItem {
  food: string;
  portion: number;
  unit: HouseholdUnit;
  gramsEquivalent?: number;
  alternatives?: string[];
}
export interface Meal {
  slot: MealSlot;
  /** HH:MM, 24-hour. */
  time?: string;
  items: MealItem[];
}
export interface PlanRule {
  kind: RuleKind;
  text: string;
}
export interface PlanTargets {
  energyKcal?: number;
  proteinG?: number;
  carbsG?: number;
  fatG?: number;
  fibreG?: number;
  fluidMl?: number;
  goalWeightKg?: number;
}
export interface DietPlanContent {
  pattern: DietPattern;
  language: 'en' | 'hi';
  targets: PlanTargets;
  meals: Meal[];
  rules: PlanRule[];
  exercise?: string;
  followUpDate?: string;
  /** Required to plan below the adult energy floor (medically supervised programme). */
  floorOverrideReason?: string;
}

const TARGET_RANGES: Record<keyof PlanTargets, [number, number]> = {
  energyKcal: [400, 6000],
  proteinG: [0, 400],
  carbsG: [0, 1000],
  fatG: [0, 400],
  fibreG: [0, 150],
  fluidMl: [0, 8000],
  goalWeightKg: [2, 300],
};

const isText = (v: unknown, max: number) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Problems with a plan's content, in reading order; empty when it can be saved. */
export function planProblems(c: DietPlanContent): string[] {
  const p: string[] = [];
  if (!DIET_PATTERNS.includes(c.pattern)) p.push('Choose the dietary pattern');
  if (c.language !== 'en' && c.language !== 'hi') p.push('Choose the plan language');
  for (const [k, v] of Object.entries(c.targets ?? {})) {
    const range = TARGET_RANGES[k as keyof PlanTargets];
    if (!range) p.push(`Unknown target ${k}`);
    else if (typeof v !== 'number' || !Number.isFinite(v) || v < range[0] || v > range[1])
      p.push(`${k} must be between ${range[0]} and ${range[1]}`);
  }
  if (!Array.isArray(c.meals) || c.meals.length === 0) p.push('Add at least one meal');
  const slots = new Set<string>();
  for (const [i, m] of (c.meals ?? []).entries()) {
    const at = `Meal ${i + 1}`;
    if (!MEAL_SLOTS.includes(m.slot)) p.push(`${at}: choose when it is eaten`);
    else if (slots.has(m.slot)) p.push(`${at}: ${m.slot.toLowerCase().replace('_', ' ')} appears twice`);
    slots.add(m.slot);
    if (m.time !== undefined && !HHMM.test(m.time)) p.push(`${at}: time must be HH:MM`);
    if (!Array.isArray(m.items) || m.items.length === 0) p.push(`${at}: add at least one food`);
    for (const [j, it] of (m.items ?? []).entries()) {
      const where = `${at}, food ${j + 1}`;
      if (!isText(it.food, 200)) p.push(`${where}: name the food`);
      if (typeof it.portion !== 'number' || !(it.portion > 0) || it.portion > 50)
        p.push(`${where}: portion must be more than 0 and at most 50`);
      if (!HOUSEHOLD_UNITS.includes(it.unit)) p.push(`${where}: choose a household unit`);
      if (it.gramsEquivalent !== undefined && !(it.gramsEquivalent > 0 && it.gramsEquivalent <= 5000))
        p.push(`${where}: grams must be between 1 and 5000`);
      if (
        it.alternatives !== undefined &&
        (!Array.isArray(it.alternatives) ||
          it.alternatives.length > 10 ||
          !it.alternatives.every((a) => isText(a, 200)))
      )
        p.push(`${where}: alternatives must be up to 10 named foods`);
    }
  }
  for (const [i, r] of (c.rules ?? []).entries()) {
    if (!RULE_KINDS.includes(r.kind) || !isText(r.text, 500))
      p.push(`Instruction ${i + 1}: choose its kind and write it (up to 500 characters)`);
  }
  if (c.exercise !== undefined && !isText(c.exercise, 1000))
    p.push('Exercise recommendation is limited to 1000 characters');
  if (c.followUpDate !== undefined && !DATE.test(c.followUpDate)) p.push('Follow-up date must be YYYY-MM-DD');
  return p;
}

/** Meals in the order of the day. */
export const orderedMeals = (meals: readonly Meal[]) =>
  [...meals].sort((a, b) => MEAL_SLOTS.indexOf(a.slot) - MEAL_SLOTS.indexOf(b.slot));

export interface PlanChange {
  /** e.g. "targets.energyKcal", "meal.BREAKFAST", "rules", "exercise". */
  path: string;
  kind: 'added' | 'removed' | 'changed';
  before: unknown;
  after: unknown;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** What changed between two versions of a plan, by target, by meal, and by section. */
export function diffPlans(before: DietPlanContent | null, after: DietPlanContent): PlanChange[] {
  const out: PlanChange[] = [];
  const push = (path: string, a: unknown, b: unknown) => {
    if (same(a, b)) return;
    out.push({
      path,
      kind: a === undefined || a === null ? 'added' : b === undefined || b === null ? 'removed' : 'changed',
      before: a ?? null,
      after: b ?? null,
    });
  };
  push('pattern', before?.pattern, after.pattern);
  const keys = [...new Set([...Object.keys(before?.targets ?? {}), ...Object.keys(after.targets ?? {})])].sort();
  for (const k of keys)
    push(`targets.${k}`, before?.targets?.[k as keyof PlanTargets], after.targets?.[k as keyof PlanTargets]);
  for (const slot of MEAL_SLOTS)
    push(
      `meal.${slot}`,
      before?.meals.find((m) => m.slot === slot),
      after.meals.find((m) => m.slot === slot),
    );
  push('rules', before?.rules?.length ? before.rules : undefined, after.rules?.length ? after.rules : undefined);
  push('exercise', before?.exercise, after.exercise);
  push('followUpDate', before?.followUpDate, after.followUpDate);
  return out;
}
