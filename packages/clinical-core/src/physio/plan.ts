import {
  EXERCISE_CATEGORIES,
  EXERCISE_REGIONS,
  LOAD_TAGS,
  MODALITIES,
  type ExerciseCategory,
  type ExerciseRegion,
  type LoadTag,
  type Modality,
} from './constants.ts';

// Rehabilitation / exercise plan content (brief §7.5 "Rehabilitation Plan Builder"): SMART
// goals, prescribed exercises with dosage, manual therapy, modalities with parameters and
// education. Versioned like diet plans; the patient sees the home programme.

export const SETTINGS = ['HOME', 'SUPERVISED'] as const;
export type Setting = (typeof SETTINGS)[number];

export interface PlanExercise {
  /** Library exercise (clinical-core `EXERCISE_LIBRARY`) or the hospital's own exercise id. */
  libraryKey?: string;
  customId?: string;
  name: string;
  region: ExerciseRegion;
  category: ExerciseCategory;
  /** What it loads — copied from the library so precaution checks see what was prescribed. */
  tags: LoadTag[];
  sets?: number;
  reps?: number;
  holdS?: number;
  perDay?: number;
  daysPerWeek?: number;
  durationMin?: number;
  /** Intensity: rate of perceived exertion (0–10) and/or external load. */
  rpe?: number;
  loadKg?: number;
  progression?: string;
  precautions?: string;
  setting: Setting;
  instructions?: string;
  /** Why the exercise stays despite a recorded precaution it conflicts with. */
  conflictReason?: string;
}

export interface PlanModality {
  type: Modality;
  region?: string;
  parameters: string;
  durationMin?: number;
  sessionsPerWeek?: number;
}

export interface RehabPlanContent {
  goals: string[];
  exercises: PlanExercise[];
  manualTherapy?: string;
  modalities: PlanModality[];
  education?: string;
  reviewDate?: string;
}

const isText = (v: unknown, max: number) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const NUMBERS: ReadonlyArray<[keyof PlanExercise, number, number, boolean]> = [
  ['sets', 1, 20, true],
  ['reps', 1, 200, true],
  ['holdS', 1, 600, true],
  ['perDay', 1, 10, true],
  ['daysPerWeek', 1, 7, true],
  ['durationMin', 1, 240, true],
  ['rpe', 0, 10, true],
  ['loadKg', 0, 300, false],
];

/** Problems with a plan's content, in reading order; empty when it can be saved. */
export function rehabPlanProblems(c: RehabPlanContent): string[] {
  const p: string[] = [];
  if (!Array.isArray(c.goals) || c.goals.length === 0) p.push('Add at least one goal');
  else if (c.goals.length > 10) p.push('Up to 10 goals');
  for (const [i, g] of (c.goals ?? []).entries())
    if (!isText(g, 300)) p.push(`Goal ${i + 1}: write it (up to 300 characters)`);
  if (!Array.isArray(c.exercises) || c.exercises.length === 0) p.push('Add at least one exercise');
  else if (c.exercises.length > 40) p.push('Up to 40 exercises');
  for (const [i, e] of (c.exercises ?? []).entries()) {
    const at = `Exercise ${i + 1}`;
    if (!isText(e.name, 120)) p.push(`${at}: name it`);
    if (!EXERCISE_REGIONS.includes(e.region)) p.push(`${at}: choose the region`);
    if (!EXERCISE_CATEGORIES.includes(e.category)) p.push(`${at}: choose the category`);
    if (!Array.isArray(e.tags) || !e.tags.every((t) => LOAD_TAGS.includes(t))) p.push(`${at}: unknown load tag`);
    if (!['HOME', 'SUPERVISED'].includes(e.setting)) p.push(`${at}: home or supervised`);
    for (const [k, min, max, int] of NUMBERS) {
      const v = e[k];
      if (v === undefined) continue;
      if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max || (int && !Number.isInteger(v)))
        p.push(`${at}: ${k} must be ${int ? 'a whole number ' : ''}between ${min} and ${max}`);
    }
    if (e.reps === undefined && e.holdS === undefined && e.durationMin === undefined)
      p.push(`${at}: give repetitions, a hold time or a duration`);
    for (const [k, max] of [
      ['progression', 300],
      ['precautions', 300],
      ['instructions', 1000],
      ['conflictReason', 500],
    ] as const)
      if (e[k] !== undefined && !isText(e[k], max)) p.push(`${at}: ${k} is limited to ${max} characters`);
  }
  if (!Array.isArray(c.modalities)) p.push('Modalities must be a list');
  else if (c.modalities.length > 10) p.push('Up to 10 modalities');
  for (const [i, m] of (c.modalities ?? []).entries()) {
    const at = `Modality ${i + 1}`;
    if (!MODALITIES.includes(m.type)) p.push(`${at}: choose the modality`);
    if (!isText(m.parameters, 300)) p.push(`${at}: record its parameters`);
    if (m.region !== undefined && !isText(m.region, 100)) p.push(`${at}: region is limited to 100 characters`);
    if (m.durationMin !== undefined && !(Number.isInteger(m.durationMin) && m.durationMin >= 1 && m.durationMin <= 120))
      p.push(`${at}: duration must be 1–120 minutes`);
    if (
      m.sessionsPerWeek !== undefined &&
      !(Number.isInteger(m.sessionsPerWeek) && m.sessionsPerWeek >= 1 && m.sessionsPerWeek <= 14)
    )
      p.push(`${at}: sessions per week must be 1–14`);
  }
  if (c.manualTherapy !== undefined && !isText(c.manualTherapy, 1000))
    p.push('Manual therapy is limited to 1000 characters');
  if (c.education !== undefined && !isText(c.education, 1000)) p.push('Education is limited to 1000 characters');
  if (c.reviewDate !== undefined && !DATE.test(c.reviewDate)) p.push('Review date must be YYYY-MM-DD');
  return p;
}

/** Stable identity of a prescribed exercise across versions. */
export const exerciseKey = (e: Pick<PlanExercise, 'libraryKey' | 'customId' | 'name'>) =>
  e.libraryKey ? `lib:${e.libraryKey}` : e.customId ? `own:${e.customId}` : `name:${e.name.trim().toLowerCase()}`;

/** The exercises the patient does at home (their home exercise programme). */
export const homeProgramme = (c: RehabPlanContent) => c.exercises.filter((e) => e.setting === 'HOME');

/** "2 × 10, hold 5 s, twice a day, 5 days a week". */
export function dosageText(e: Partial<PlanExercise>): string {
  const parts: string[] = [];
  if (e.sets && e.reps) parts.push(`${e.sets} × ${e.reps}`);
  else if (e.reps) parts.push(`${e.reps} repetitions`);
  if (e.holdS) parts.push(`hold ${e.holdS} s`);
  if (e.durationMin) parts.push(`${e.durationMin} min`);
  if (e.loadKg) parts.push(`${e.loadKg} kg`);
  if (e.rpe !== undefined) parts.push(`effort ${e.rpe}/10`);
  if (e.perDay) parts.push(e.perDay === 1 ? 'once a day' : e.perDay === 2 ? 'twice a day' : `${e.perDay} times a day`);
  if (e.daysPerWeek) parts.push(e.daysPerWeek === 7 ? 'every day' : `${e.daysPerWeek} days a week`);
  return parts.join(', ');
}

export interface RehabPlanChange {
  /** e.g. "goals", "exercise.lib:quad_set", "modalities". */
  path: string;
  label: string;
  kind: 'added' | 'removed' | 'changed';
  before: unknown;
  after: unknown;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** What changed between two versions: goals, each exercise (matched by identity), modalities, the rest. */
export function diffRehabPlans(before: RehabPlanContent | null, after: RehabPlanContent): RehabPlanChange[] {
  const out: RehabPlanChange[] = [];
  const push = (path: string, label: string, a: unknown, b: unknown) => {
    if (same(a, b)) return;
    out.push({
      path,
      label,
      kind: a === undefined || a === null ? 'added' : b === undefined || b === null ? 'removed' : 'changed',
      before: a ?? null,
      after: b ?? null,
    });
  };
  push('goals', 'Goals', before?.goals, after.goals);
  const prev = new Map((before?.exercises ?? []).map((e) => [exerciseKey(e), e]));
  const next = new Map(after.exercises.map((e) => [exerciseKey(e), e]));
  for (const k of [...new Set([...prev.keys(), ...next.keys()])])
    push(`exercise.${k}`, (next.get(k) ?? prev.get(k))?.name ?? k, prev.get(k), next.get(k));
  push(
    'modalities',
    'Modalities',
    before?.modalities?.length ? before.modalities : undefined,
    after.modalities.length ? after.modalities : undefined,
  );
  push('manualTherapy', 'Manual therapy', before?.manualTherapy, after.manualTherapy);
  push('education', 'Education', before?.education, after.education);
  push('reviewDate', 'Review date', before?.reviewDate, after.reviewDate);
  return out;
}
