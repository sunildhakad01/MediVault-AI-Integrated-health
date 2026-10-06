import { describe, expect, it } from 'vitest';
import { valueProblem } from '../src/fields/values.ts';
import { computeValues } from '../src/fields/computed.ts';
import { definitionProblems, evaluateObligations } from '../src/fields/obligations.ts';
import { currentForm } from '../src/forms/registry.ts';
import { PHYSIO_ENCOUNTER, positiveRedFlags } from '../src/forms/physiotherapy.ts';
import { BODY_CHART } from '../src/diagrams/body.ts';
import { annotationsProblem, compareCharts, siteLabel, type Annotation } from '../src/diagrams/engine.ts';
import { diagramById } from '../src/diagrams/index.ts';
import { EXERCISE_LIBRARY, libraryExercise, LIBRARY_REVIEW_STATUS } from '../src/physio/exercises.ts';
import { EXERCISE_CATEGORIES, EXERCISE_REGIONS, LOAD_TAGS, mmtNumeric } from '../src/physio/constants.ts';
import {
  diffRehabPlans,
  dosageText,
  exerciseKey,
  homeProgramme,
  rehabPlanProblems,
  type PlanExercise,
  type RehabPlanContent,
} from '../src/physio/plan.ts';
import {
  activePrecautions,
  blockingRehab,
  checkRehabPlan,
  conflict,
  precautionText,
  type PrecautionRecord,
} from '../src/physio/safety.ts';
import { workspaceForSpecialty } from '../src/workspace/map.ts';

const field = (id: string) => {
  const f = PHYSIO_ENCOUNTER.fields.find((x) => x.id === id);
  if (!f) throw new Error(id);
  return f;
};

describe('PHYSIOTHERAPY form', () => {
  it('is a valid definition, current for the workspace, and routed from the specialty', () => {
    expect(definitionProblems(PHYSIO_ENCOUNTER)).toEqual([]);
    expect(currentForm('PHYSIOTHERAPY')).toBe(PHYSIO_ENCOUNTER);
    expect(workspaceForSpecialty('Physiotherapy')).toBe('PHYSIOTHERAPY');
    expect(workspaceForSpecialty('Sports Rehabilitation')).toBe('PHYSIOTHERAPY');
  });

  it('the assessment requires precautions, red flags, body chart, ROM, MMT, goals; a session requires its record', () => {
    const ctx = (type: string, fields: Record<string, unknown> = {}, ageYears = 40) => ({
      fields: { ...fields, 'encounter.type': type },
      actor: {},
      patient: { ageYears },
    });
    const first = evaluateObligations(PHYSIO_ENCOUNTER, ctx('NEW')).missing;
    expect(first).toEqual(
      expect.arrayContaining([
        'physio.precautions',
        'physio.redFlag.caudaEquina',
        'physio.bodyChart',
        'physio.rom',
        'physio.mmt',
        'physio.goals',
        'physio.functionalLimitations',
      ]),
    );
    expect(first).not.toContain('physio.sessionTreatment');
    expect(first).not.toContain('physio.fallsHistory');
    const session = evaluateObligations(PHYSIO_ENCOUNTER, ctx('FOLLOW_UP')).missing;
    expect(session).toEqual(expect.arrayContaining(['physio.sessionTreatment', 'physio.sessionResponse']));
    expect(session).not.toContain('physio.precautions');
    expect(session).not.toContain('physio.bodyChart');
    // Falls history and fear of falling are required from 65.
    expect(evaluateObligations(PHYSIO_ENCOUNTER, ctx('NEW', {}, 70)).missing).toEqual(
      expect.arrayContaining(['physio.fallsHistory', 'physio.fearOfFalling', 'physio.balance']),
    );
    // A positive red flag requires a decision; continuing requires a rationale.
    const flagged = evaluateObligations(PHYSIO_ENCOUNTER, ctx('NEW', { 'physio.redFlag.fracture': 'YES' })).missing;
    expect(flagged).toContain('physio.redFlagDecision');
    const cont = evaluateObligations(
      PHYSIO_ENCOUNTER,
      ctx('NEW', { 'physio.redFlag.fracture': 'YES', 'physio.redFlagDecision': 'CLEARED_AFTER_ASSESSMENT' }),
    ).missing;
    expect(cont).toContain('physio.redFlagRationale');
    // Radicular symptoms require the neuro screen.
    expect(evaluateObligations(PHYSIO_ENCOUNTER, ctx('NEW', { 'physio.radiating': 'RADICULAR' })).missing).toEqual(
      expect.arrayContaining(['physio.dermatomes', 'physio.reflexes']),
    );
    expect(positiveRedFlags({ 'physio.redFlag.fracture': 'YES', 'physio.redFlag.infection': 'NO' })).toEqual([
      'fracture',
    ]);
  });

  it('computes gait speed (10MWT) and grip limb symmetry index (§8.2)', () => {
    const c = computeValues(PHYSIO_ENCOUNTER, {
      'physio.tenMwtDistance': 6,
      'physio.tenMwtTime': 5,
      'physio.involvedSide': 'LEFT',
      'physio.gripLeft': 18,
      'physio.gripRight': 30,
    });
    expect(c['physio.gaitSpeed']).toMatchObject({
      value: 1.2,
      calcId: 'gait_speed',
      inputs: { distanceM: 6, timeS: 5 },
    });
    expect(c['physio.gripLsi']).toMatchObject({ value: 60, calcId: 'lsi_pct', inputs: { involvedSide: 'LEFT' } });
    expect(
      computeValues(PHYSIO_ENCOUNTER, { 'physio.gripLeft': 18, 'physio.gripRight': 30 })['physio.gripLsi'],
    ).toBeUndefined();
  });
});

describe('rows values', () => {
  const rom = field('physio.rom').value;
  const mmt = field('physio.mmt').value;
  const prec = field('physio.precautions').value;

  it('ROM: movement must belong to the joint; limbs need a side, the spine has none; no duplicate rows', () => {
    expect(
      valueProblem(rom, [
        { joint: 'knee', movement: 'flexion', side: 'LEFT', active: 95, passive: 105, endFeel: 'FIRM' },
      ]),
    ).toBeNull();
    expect(valueProblem(rom, [{ joint: 'knee', movement: 'abduction', side: 'LEFT', active: 10 }])).toBe(
      'row 1: movement does not belong to that joint',
    );
    expect(valueProblem(rom, [{ joint: 'knee', movement: 'flexion', active: 95 }])).toBe('row 1: side is required');
    expect(valueProblem(rom, [{ joint: 'cervical', movement: 'flexion', active: 40 }])).toBeNull();
    expect(valueProblem(rom, [{ joint: 'cervical', movement: 'flexion', side: 'LEFT', active: 40 }])).toBe(
      'row 1: side does not apply here',
    );
    expect(
      valueProblem(rom, [
        { joint: 'knee', movement: 'flexion', side: 'LEFT', active: 95 },
        { joint: 'knee', movement: 'flexion', side: 'LEFT', active: 100 },
      ]),
    ).toBe('row 2: the same joint / movement / side appears twice');
    expect(valueProblem(rom, [{ joint: 'knee', movement: 'flexion', side: 'LEFT', active: 250 }])).toBe(
      'row 1: active must be between -30 and 200',
    );
    expect(valueProblem(rom, [{ joint: 'knee', movement: 'flexion', side: 'LEFT', active: 90, extra: 1 }])).toBe(
      'row 1: unknown column extra',
    );
  });

  it('MMT grades are Oxford 0–5 with +/−; trunk groups have no side', () => {
    expect(valueProblem(mmt, [{ group: 'knee_extensors', side: 'RIGHT', grade: '4-' }])).toBeNull();
    expect(valueProblem(mmt, [{ group: 'knee_extensors', side: 'RIGHT', grade: '6' }])).toBe(
      'row 1: grade is not one of the allowed choices',
    );
    expect(valueProblem(mmt, [{ group: 'trunk_flexors', grade: '4' }])).toBeNull();
    expect(mmtNumeric('4-')).toBeCloseTo(3.667, 3);
    expect(mmtNumeric('4+')).toBeCloseTo(4.333, 3);
    expect(mmtNumeric('5')).toBe(5);
    expect(mmtNumeric('x')).toBeNull();
  });

  it('precautions: "none" stands alone; weight-bearing needs its status (and % for PWB); ROM restriction needs region and details', () => {
    expect(valueProblem(prec, [{ type: 'NONE' }])).toBeNull();
    expect(valueProblem(prec, [{ type: 'NONE' }, { type: 'SPINAL' }])).toBe(
      '"none" cannot be combined with other rows',
    );
    expect(valueProblem(prec, [{ type: 'WEIGHT_BEARING', region: 'knee', side: 'LEFT' }])).toBe(
      'row 1: weight-bearing is required',
    );
    expect(valueProblem(prec, [{ type: 'WEIGHT_BEARING', weightBearing: 'PWB', region: 'knee', side: 'LEFT' }])).toBe(
      'row 1: partial weight-bearing % is required',
    );
    expect(
      valueProblem(prec, [
        {
          type: 'WEIGHT_BEARING',
          weightBearing: 'PWB',
          weightBearingPct: 50,
          region: 'knee',
          side: 'LEFT',
          until: '2026-11-15',
        },
      ]),
    ).toBeNull();
    expect(valueProblem(prec, [{ type: 'SPINAL', weightBearing: 'NWB' }])).toBe(
      'row 1: weight-bearing does not apply here',
    );
    expect(valueProblem(prec, [{ type: 'ROM_RESTRICTION', region: 'knee' }])).toBe('row 1: details is required');
    expect(valueProblem(prec, [{ type: 'STERNAL', until: '2026-02-30' }])).toBe(
      'row 1: until must be a date (YYYY-MM-DD)',
    );
  });
});

describe('diagram engine: body chart (§7.0.7)', () => {
  const pin = (over: Partial<Annotation> = {}): Annotation => ({
    id: 'a1',
    kind: 'pin',
    view: 'anterior',
    region: 'knee',
    side: 'LEFT',
    finding: 'PAIN',
    intensity: 6,
    x: 0.4,
    y: 0.7,
    ...over,
  });

  it('is registered with region bindings left for the importer (no hand-typed SNOMED codes)', () => {
    expect(diagramById('physio.bodychart')).toBe(BODY_CHART);
    expect(BODY_CHART.regions.every((r) => r.snomed === null)).toBe(true);
    expect(new Set(BODY_CHART.regions.map((r) => r.id)).size).toBe(BODY_CHART.regions.length);
    expect(valueProblem(field('physio.bodyChart').value, [pin()])).toBeNull();
  });

  it('enforces the laterality invariant, views, kinds, coordinates and unique ids', () => {
    expect(annotationsProblem(BODY_CHART, [pin({ side: undefined })])).toBe(
      'finding 1: Knee needs a side (left, right or both)',
    );
    expect(annotationsProblem(BODY_CHART, [pin({ region: 'lumbar', view: 'posterior' })])).toBe(
      'finding 1: Lower back / lumbar spine has no side',
    );
    expect(annotationsProblem(BODY_CHART, [pin({ region: 'lumbar', view: 'posterior', side: undefined })])).toBeNull();
    expect(annotationsProblem(BODY_CHART, [pin({ region: 'lumbar', side: undefined })])).toBe(
      'finding 1: Lower back / lumbar spine is not on that view',
    );
    expect(annotationsProblem(BODY_CHART, [pin({ x: 1.2 })])).toBe('finding 1: position must be on the diagram');
    expect(annotationsProblem(BODY_CHART, [pin({ kind: 'arrow' })])).toBe('finding 1: an arrow needs an end point');
    expect(annotationsProblem(BODY_CHART, [pin({ kind: 'arrow', x2: 0.4, y2: 0.9 })])).toBeNull();
    expect(annotationsProblem(BODY_CHART, [pin({ x2: 0.4, y2: 0.9 })])).toBe(
      'finding 1: only arrows have an end point',
    );
    expect(annotationsProblem(BODY_CHART, [pin(), pin()])).toBe('finding 2: needs a unique id');
    expect(annotationsProblem(BODY_CHART, [pin({ intensity: 11 })])).toBe(
      'finding 1: intensity must be a whole number from 0 to 10',
    );
    expect(annotationsProblem(BODY_CHART, [pin({ finding: 'ITCH' })])).toBe('finding 1: choose what the finding is');
    expect(annotationsProblem(BODY_CHART, 'x')).toBe('must be a list of findings');
  });

  it('compares two dated charts by site and finding', () => {
    const before = [pin(), pin({ id: 'a2', region: 'lumbar', view: 'posterior', side: undefined, intensity: 4 })];
    const after = [
      pin({ id: 'b1', intensity: 3 }),
      pin({ id: 'b2', region: 'thigh', side: 'LEFT', finding: 'PARAESTHESIA', intensity: undefined }),
    ];
    const diff = compareCharts(BODY_CHART, before, after);
    expect(diff).toEqual([
      expect.objectContaining({ site: 'Lower back / lumbar spine', kind: 'removed', before: 4, after: null }),
      expect.objectContaining({
        site: 'Thigh (left)',
        finding: 'PARAESTHESIA',
        kind: 'added',
        before: null,
        after: null,
      }),
      expect.objectContaining({ site: 'Knee (left)', kind: 'changed', before: 6, after: 3 }),
    ]);
    expect(siteLabel(BODY_CHART, { region: 'knee', side: 'BILATERAL' })).toBe('Knee (both sides)');
  });
});

describe('exercise library', () => {
  it('has about 60 generic exercises with valid regions, categories, tags and a dosage; pending clinical review', () => {
    expect(EXERCISE_LIBRARY.length).toBeGreaterThanOrEqual(60);
    expect(new Set(EXERCISE_LIBRARY.map((e) => e.key)).size).toBe(EXERCISE_LIBRARY.length);
    for (const e of EXERCISE_LIBRARY) {
      expect(EXERCISE_REGIONS).toContain(e.region);
      expect(EXERCISE_CATEGORIES).toContain(e.category);
      for (const t of e.tags) expect(LOAD_TAGS).toContain(t);
      expect(e.dosage.reps ?? e.dosage.holdS ?? e.dosage.durationMin).toBeDefined();
      expect(e.instructions.length).toBeGreaterThan(20);
    }
    expect(LIBRARY_REVIEW_STATUS).toBe('DRAFT_PENDING_CLINICAL_REVIEW');
    expect(libraryExercise('quad_set')?.name).toBe('Static quadriceps');
    expect(libraryExercise('nope')).toBeNull();
  });
});

const lib = (key: string, over: Partial<PlanExercise> = {}): PlanExercise => {
  const e = libraryExercise(key);
  if (!e) throw new Error(key);
  return {
    libraryKey: e.key,
    name: e.name,
    region: e.region,
    category: e.category,
    tags: [...e.tags],
    ...e.dosage,
    setting: 'HOME',
    ...over,
  };
};
const plan = (exercises: PlanExercise[], over: Partial<RehabPlanContent> = {}): RehabPlanContent => ({
  goals: ['Climb one flight of stairs without a rail within 6 weeks'],
  exercises,
  modalities: [],
  ...over,
});

describe('rehabilitation plan', () => {
  it('validates goals, exercises, dosage and modalities', () => {
    expect(rehabPlanProblems(plan([lib('quad_set')]))).toEqual([]);
    expect(rehabPlanProblems(plan([], { goals: [] }))).toEqual(['Add at least one goal', 'Add at least one exercise']);
    expect(rehabPlanProblems(plan([lib('quad_set', { reps: 0 })]))).toEqual([
      'Exercise 1: reps must be a whole number between 1 and 200',
    ]);
    expect(rehabPlanProblems(plan([lib('quad_set', { reps: undefined, holdS: undefined, sets: undefined })]))).toEqual([
      'Exercise 1: give repetitions, a hold time or a duration',
    ]);
    expect(rehabPlanProblems(plan([lib('quad_set')], { modalities: [{ type: 'TENS', parameters: '' }] }))).toEqual([
      'Modality 1: record its parameters',
    ]);
    expect(rehabPlanProblems(plan([lib('quad_set', { setting: 'CLINIC' as never })]))).toEqual([
      'Exercise 1: home or supervised',
    ]);
  });

  it('describes dosage in words and lists the home programme', () => {
    expect(dosageText(lib('quad_set'))).toBe('1 × 10, hold 5 s, twice a day, every day');
    expect(dosageText({ durationMin: 10, perDay: 1, daysPerWeek: 5 })).toBe('10 min, once a day, 5 days a week');
    const p = plan([lib('quad_set'), lib('step_up', { setting: 'SUPERVISED' })]);
    expect(homeProgramme(p).map((e) => e.libraryKey)).toEqual(['quad_set']);
  });

  it('diffs versions by exercise identity, keeping the earlier version intact', () => {
    const v1 = plan([lib('quad_set'), lib('heel_slide')]);
    const v2 = plan([lib('quad_set', { reps: 15 }), lib('step_up')], { reviewDate: '2026-11-20' });
    const d = diffRehabPlans(v1, v2);
    expect(d.map((c) => [c.path, c.kind])).toEqual([
      ['exercise.lib:quad_set', 'changed'],
      ['exercise.lib:heel_slide', 'removed'],
      ['exercise.lib:step_up', 'added'],
      ['reviewDate', 'added'],
    ]);
    expect(v1.exercises[0]?.reps).toBe(10);
    expect(exerciseKey({ name: ' My Drill ' })).toBe('name:my drill');
    expect(diffRehabPlans(null, v1).map((c) => c.kind)).toEqual(['added', 'added', 'added']);
  });
});

describe('rehabilitation plan safety (§7.5 acceptance)', () => {
  const today = '2026-10-06';
  const noFlags = { positive: [], decision: null };
  const sternal: PrecautionRecord = { type: 'STERNAL', until: '2026-12-01' };

  it('flags each precaution against what the exercise loads', () => {
    expect(conflict(sternal, lib('wall_push_up'))).toBe('loads the upper limbs (sternal precautions)');
    expect(conflict(sternal, lib('quad_set'))).toBeNull();
    expect(conflict({ type: 'WEIGHT_BEARING', weightBearing: 'NWB' }, lib('calf_raise'))).toBe(
      'loads the lower limb while weight-bearing is NWB',
    );
    expect(conflict({ type: 'WEIGHT_BEARING', weightBearing: 'WBAT' }, lib('calf_raise'))).toBeNull();
    expect(conflict({ type: 'SPINAL' }, lib('knee_to_chest'))).toBe('loads spinal flexion, rotation or lifting');
    expect(conflict({ type: 'FRACTURE_RISK_OSTEOPOROSIS' }, lib('partial_curl_up'))).toBe(
      'includes spinal flexion, rotation or impact',
    );
    expect(conflict({ type: 'BONE_METASTASES' }, lib('band_row'))).toBe(
      'includes impact, resistance, lifting or rotation',
    );
    expect(conflict({ type: 'DVT_ACTIVE' }, lib('ankle_pumps'))).toBe(
      'active DVT: review every exercise before prescribing',
    );
    expect(conflict({ type: 'DVT_RISK' }, lib('ankle_pumps'))).toBeNull();
    // Region-scoped precautions affect that region only.
    const romKnee: PrecautionRecord = {
      type: 'ROM_RESTRICTION',
      region: 'knee',
      details: 'flexion ≤ 90° until 6 weeks',
    };
    expect(conflict(romKnee, lib('heel_slide'))).toBe('moves into the restricted range');
    expect(conflict(romKnee, lib('pendulum'))).toBeNull();
    expect(conflict({ type: 'RECENT_GRAFT', region: 'lower_limb' }, lib('hamstring_stretch'))).toBe(
      'stretches or loads the grafted area',
    );
    expect(conflict({ type: 'RECENT_GRAFT', region: 'upper_limb' }, lib('hamstring_stretch'))).toBeNull();
  });

  it('a conflict blocks publishing until removed or kept with a reason; lapsed precautions do not apply', () => {
    const f = checkRehabPlan(plan([lib('wall_push_up'), lib('quad_set')]), {
      precautions: [sternal],
      redFlags: noFlags,
      today,
    });
    expect(blockingRehab(f)).toEqual([
      expect.objectContaining({ code: 'PRECAUTION_CONFLICT', exerciseIndex: 0, precaution: 'STERNAL' }),
    ]);
    const kept = checkRehabPlan(
      plan([lib('wall_push_up', { conflictReason: 'Surgeon cleared light wall push-ups' })]),
      {
        precautions: [sternal],
        redFlags: noFlags,
        today,
      },
    );
    expect(kept).toEqual([expect.objectContaining({ severity: 'WARN' })]);
    expect(blockingRehab(kept)).toEqual([]);
    expect(
      checkRehabPlan(plan([lib('wall_push_up')]), {
        precautions: [{ ...sternal, until: '2026-10-05' }],
        redFlags: noFlags,
        today,
      }),
    ).toEqual([]);
    expect(
      activePrecautions([sternal, { type: 'SPINAL', until: '2026-10-06' }, { type: 'DVT_RISK' }], today),
    ).toHaveLength(3);
  });

  it('a positive red flag blocks publishing until a decision; hold keeps it blocked; continuing needs a rationale', () => {
    const p = plan([lib('quad_set')]);
    const run = (decision: string | null, rationale?: string) =>
      blockingRehab(
        checkRehabPlan(p, {
          precautions: [],
          redFlags: { positive: ['caudaEquina'], decision: decision as never, rationale },
          today,
        }),
      );
    expect(run(null)).toEqual([expect.objectContaining({ code: 'RED_FLAG_UNRESOLVED' })]);
    expect(run(null)[0]?.message).toContain('Cauda equina syndrome suspected');
    expect(run('REFERRED_HOLD_TREATMENT')).toEqual([expect.objectContaining({ code: 'RED_FLAG_HOLD' })]);
    expect(run('CLEARED_AFTER_ASSESSMENT', 'short')).toEqual([
      expect.objectContaining({ code: 'RED_FLAG_UNRESOLVED' }),
    ]);
    expect(run('REFERRED_CONTINUE_WITH_PRECAUTIONS', 'Urgent MRI booked; continuing gentle mobility only')).toEqual([]);
  });

  it('writes precaution banners in plain words', () => {
    expect(
      precautionText({
        type: 'WEIGHT_BEARING',
        weightBearing: 'PWB',
        weightBearingPct: 50,
        side: 'LEFT',
        region: 'knee',
        until: '2026-11-15',
      }),
    ).toBe('Weight-bearing restriction: PWB 50 % (left knee) until 2026-11-15');
    expect(precautionText({ type: 'STERNAL' })).toBe('Sternal precautions');
  });
});
