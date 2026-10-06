import { any, eq, isIn, type Rule } from '../fields/rules.ts';
import type { FieldDefinition, FormDefinition, Obligation, ValueSpec } from '../fields/types.ts';
import { DIET_PATTERNS } from '../nutrition/plan.ts';
import { GENERAL_ENCOUNTER } from './general.ts';

// NUTRITION workspace encounter form (brief §7.1 intake, §7.0.5 NUTRITION column). Vital-sign
// definitions (and their FHIR vital-signs LOINC codes) are shared with the GENERAL form;
// nutrition-specific measurements use local observation codes until the terminology import
// confirms LOINC codes for them.

const shared = (id: string, patch: Partial<FieldDefinition> = {}): FieldDefinition => {
  const f = GENERAL_ENCOUNTER.fields.find((x) => x.id === id);
  if (!f) throw new Error(`nutrition form: no shared field ${id}`);
  return { ...f, ...patch };
};

const n = (
  id: string,
  label: string,
  section: string,
  value: ValueSpec,
  obligation: Obligation,
  extra: Partial<FieldDefinition> = {},
): FieldDefinition => ({
  id: `nutrition.${id}`,
  label,
  workspace: 'NUTRITION',
  section,
  control:
    value.type === 'number'
      ? 'number-unit'
      : value.type === 'multi'
        ? 'chips'
        : value.type === 'enum'
          ? 'segmented'
          : value.type === 'tri-state'
            ? 'tri-state'
            : 'free-text',
  value,
  obligation,
  provenance: value.type === 'text' || value.type === 'number' ? 'P6_AUTHORED' : 'P5_SELECTED',
  storage:
    value.type === 'number' && !extra.computed
      ? { kind: 'observation', code: `LOCAL:nutrition.${id}` }
      : { kind: 'json', table: 'encounter_sections', path: `nutrition.${id}`, schemaVersion: 1 },
  editable: true,
  ...extra,
});

const computedField = (
  id: string,
  label: string,
  section: string,
  calc: string,
  unit: string,
  min: number,
  max: number,
  extra: Partial<FieldDefinition> = {},
): FieldDefinition =>
  n(id, label, section, { type: 'number', min, max }, 'O', {
    unit,
    computed: calc,
    provenance: 'P2_COMPUTED',
    provenanceSource: `calc:${calc}@1`,
    editable: false,
    storage: { kind: 'json', table: 'encounter_sections', path: `nutrition.${id}`, schemaVersion: 1 },
    ...extra,
  });

export const GOALS = [
  'weight_loss',
  'weight_gain',
  'maintenance',
  'glycaemic_control',
  'lipid_management',
  'sports_nutrition',
  'pregnancy_lactation',
  'clinical_nutrition_support',
  'other',
] as const;

/** Clinician-observed concerns; not a scored screening instrument (SCOFF is not enabled — §8.3). */
export const EATING_CONCERNS = [
  'NONE_IDENTIFIED',
  'RESTRICTIVE_EATING_CONCERN',
  'COMPENSATORY_BEHAVIOUR_REPORTED',
  'LOSS_OF_CONTROL_EATING_REPORTED',
  'MARKED_WEIGHT_SHAPE_PREOCCUPATION',
  'RAPID_UNEXPLAINED_WEIGHT_LOSS',
] as const;
const CONCERNS_PRESENT = EATING_CONCERNS.filter((c) => c !== 'NONE_IDENTIFIED');
export const eatingConcernPresent: Rule = isIn('nutrition.eatingConcern', [...CONCERNS_PRESENT]);

const FREQUENCY = ['never', 'monthly', 'weekly', 'two_to_three_weekly', 'daily'] as const;
const nrsAtRisk: Rule = { op: 'gte', left: { field: 'nutrition.nrs2002' }, right: { value: 3 } };

export const NUTRITION_ENCOUNTER: FormDefinition = {
  id: 'nutrition.encounter',
  version: 1,
  workspace: 'NUTRITION',
  fields: [
    // ── reason and goal ──
    shared('core.complaint', { label: 'Reason for referral / visit' }),
    n('goal', 'Goal', 'intake', { type: 'multi', values: GOALS }, 'M'),
    // ── anthropometry ──
    shared('vitals.weight', { section: 'anthropometry', obligation: 'M', condition: undefined }),
    shared('vitals.height', { section: 'anthropometry', obligation: 'R', helpText: 'Needed for energy targets' }),
    shared('vitals.bmi', {
      section: 'anthropometry',
      helpText: 'Asian-Indian cut-offs: overweight ≥ 23, obesity ≥ 25',
    }),
    n('waist', 'Waist circumference', 'anthropometry', { type: 'number', min: 30, max: 250 }, 'R', { unit: 'cm' }),
    n('hip', 'Hip circumference', 'anthropometry', { type: 'number', min: 30, max: 250 }, 'O', { unit: 'cm' }),
    computedField('whr', 'Waist–hip ratio', 'anthropometry', 'whr', '', 0.3, 3),
    n('muac', 'Mid-upper-arm circumference', 'anthropometry', { type: 'number', min: 5, max: 70 }, 'O', { unit: 'cm' }),
    n('tricepsSkinfold', 'Triceps skinfold', 'anthropometry', { type: 'number', min: 1, max: 80 }, 'O', { unit: 'mm' }),
    n('bodyFatPct', 'Body fat', 'anthropometry', { type: 'number', min: 2, max: 75 }, 'O', { unit: '%' }),
    n('fatFreeMass', 'Fat-free mass', 'anthropometry', { type: 'number', min: 1, max: 200 }, 'O', { unit: 'kg' }),
    n('muscleMass', 'Muscle mass', 'anthropometry', { type: 'number', min: 1, max: 200 }, 'O', { unit: 'kg' }),
    n('visceralFat', 'Visceral fat level', 'anthropometry', { type: 'number', min: 1, max: 60, integer: true }, 'O', {
      unit: '{level}',
    }),
    n('totalBodyWater', 'Total body water', 'anthropometry', { type: 'number', min: 1, max: 150 }, 'O', { unit: 'L' }),
    shared('vitals.bpSystolic', { section: 'anthropometry', obligation: 'R' }),
    shared('vitals.bpDiastolic', { section: 'anthropometry', obligation: 'R' }),
    shared('vitals.pulse', { section: 'anthropometry', obligation: 'R' }),
    n('oedema', 'Oedema', 'anthropometry', { type: 'tri-state' }, 'R'),
    n('handgrip', 'Handgrip strength', 'anthropometry', { type: 'number', min: 1, max: 100 }, 'O', { unit: 'kg' }),
    // ── dietary history ──
    n('recall24h', '24-hour recall', 'dietary', { type: 'recall' }, 'C', {
      condition: eq('encounter.type', 'NEW'),
      helpText: 'Required at the first visit',
      control: 'grid',
    }),
    n('mealTiming', 'Usual meal timings', 'dietary', { type: 'text', maxLength: 300 }, 'R'),
    n(
      'mealSkipping',
      'Meals usually skipped',
      'dietary',
      { type: 'multi', values: ['none', 'breakfast', 'lunch', 'dinner', 'snacks'] },
      'R',
    ),
    n('foodFrequency', 'Food frequency (summary)', 'dietary', { type: 'text', maxLength: 1000 }, 'R'),
    n('portionSizes', 'Usual portion sizes (household units)', 'dietary', { type: 'text', maxLength: 500 }, 'R'),
    n('waterIntake', 'Water intake', 'dietary', { type: 'number', min: 0, max: 10 }, 'R', { unit: 'L/d' }),
    n('eatingOut', 'Eating out', 'dietary', { type: 'enum', values: FREQUENCY }, 'R'),
    n('foodDelivery', 'Food delivery', 'dietary', { type: 'enum', values: FREQUENCY }, 'R'),
    n(
      'oilType',
      'Cooking oil used',
      'dietary',
      {
        type: 'multi',
        values: [
          'mustard',
          'groundnut',
          'sunflower',
          'rice_bran',
          'soybean',
          'coconut',
          'sesame',
          'olive',
          'ghee',
          'vanaspati',
          'palm',
          'other',
        ],
      },
      'R',
    ),
    n('oilLitresPerMonth', 'Household oil per month', 'dietary', { type: 'number', min: 0, max: 100 }, 'R', {
      unit: 'L',
    }),
    n('householdSize', 'People in the household', 'dietary', { type: 'number', min: 1, max: 50, integer: true }, 'R', {
      unit: '{persons}',
    }),
    computedField('oilPerCapita', 'Oil per person per day', 'dietary', 'per_capita_oil', 'mL/d', 0, 5000),
    n('supplements', 'Supplements', 'dietary', { type: 'text', maxLength: 500 }, 'R'),
    // ── Indian dietary pattern ──
    n('dietPattern', 'Dietary pattern', 'pattern', { type: 'enum', values: DIET_PATTERNS }, 'M'),
    n('fasting', 'Religious fasting (pattern and frequency)', 'pattern', { type: 'text', maxLength: 300 }, 'R'),
    n('regionalPreference', 'Regional preference', 'pattern', { type: 'text', maxLength: 200 }, 'R'),
    n('culturalRestrictions', 'Cultural restrictions', 'pattern', { type: 'text', maxLength: 500 }, 'R'),
    // ── lifestyle ──
    n(
      'activityLevel',
      'Activity level',
      'lifestyle',
      { type: 'enum', values: ['sedentary', 'light', 'moderate', 'very_active', 'extra_active'] },
      'R',
      { helpText: 'Used for TDEE' },
    ),
    n('activityDetails', 'Activity type, duration and frequency', 'lifestyle', { type: 'text', maxLength: 300 }, 'R'),
    n('sleepHours', 'Sleep', 'lifestyle', { type: 'number', min: 0, max: 24 }, 'R', { unit: 'h/d' }),
    n('appetite', 'Appetite', 'lifestyle', { type: 'enum', values: ['poor', 'fair', 'good', 'increased'] }, 'R'),
    n('satiety', 'Satiety', 'lifestyle', { type: 'enum', values: ['early', 'normal', 'delayed'] }, 'R'),
    n(
      'giSymptoms',
      'GI symptoms',
      'lifestyle',
      {
        type: 'multi',
        values: ['none', 'bloating', 'constipation', 'diarrhoea', 'acidity', 'nausea', 'vomiting', 'abdominal_pain'],
      },
      'R',
    ),
    n('motivation', 'Motivation (0–10)', 'lifestyle', { type: 'number', min: 0, max: 10, integer: true }, 'R', {
      unit: '{score}',
      control: 'nrs',
    }),
    n(
      'readiness',
      'Readiness to change',
      'lifestyle',
      { type: 'enum', values: ['precontemplation', 'contemplation', 'preparation', 'action', 'maintenance'] },
      'R',
    ),
    n('previousDiets', 'Previous diet attempts and outcome', 'lifestyle', { type: 'text', maxLength: 500 }, 'R'),
    n(
      'foodDecisionMaker',
      'Who decides and cooks the food at home',
      'lifestyle',
      { type: 'text', maxLength: 200 },
      'M',
    ),
    // ── screening ──
    n('nrs2002', 'NRS-2002 total score', 'screening', { type: 'number', min: 0, max: 7, integer: true }, 'R', {
      unit: '{score}',
      helpText: '≥ 3: at nutritional risk (Kondrup 2003)',
      visibility: { op: 'gte', left: { patient: 'ageYears' }, right: { value: 18 } },
    }),
    n('sga', 'Subjective Global Assessment', 'screening', { type: 'enum', values: ['A', 'B', 'C'] }, 'O', {
      helpText: 'A well nourished · B moderately · C severely malnourished',
    }),
    n(
      'glim',
      'GLIM malnutrition',
      'screening',
      { type: 'enum', values: ['NOT_MET', 'STAGE_1_MODERATE', 'STAGE_2_SEVERE'] },
      'C',
      {
        condition: any(nrsAtRisk, isIn('nutrition.sga', ['B', 'C'])),
        helpText: 'Required when malnutrition is suspected',
      },
    ),
    n('idrs', 'Indian Diabetes Risk Score', 'screening', { type: 'number', min: 0, max: 100, integer: true }, 'O', {
      unit: '{score}',
    }),
    n(
      'eatingConcern',
      'Eating-disorder concern (clinician checklist)',
      'screening',
      { type: 'multi', values: EATING_CONCERNS },
      'C',
      {
        condition: isIn('nutrition.goal', ['weight_loss']),
        helpText: 'Required when the goal includes weight loss. Not a scored instrument.',
      },
    ),
    n(
      'eatingConcernDecision',
      'Decision after an eating-disorder concern',
      'screening',
      { type: 'enum', values: ['REFER', 'CONTINUE_WITH_RATIONALE'] },
      'C',
      {
        condition: eatingConcernPresent,
      },
    ),
    n('eatingConcernRationale', 'Rationale for continuing', 'screening', { type: 'text', maxLength: 1000 }, 'C', {
      condition: eq('nutrition.eatingConcernDecision', 'CONTINUE_WITH_RATIONALE'),
    }),
    // ── nutrition analysis (computed) ──
    computedField('bmr', 'BMR (Mifflin-St Jeor)', 'analysis', 'bmr_msj', 'kcal/d', 300, 10000),
    computedField('tdee', 'TDEE', 'analysis', 'tdee', 'kcal/d', 300, 20000),
    computedField('ibw', 'Ideal body weight (Devine)', 'analysis', 'ibw_devine', 'kg', 10, 200),
    computedField('adjbw', 'Adjusted body weight (BMI ≥ 30)', 'analysis', 'adjbw', 'kg', 10, 300),
    n('proteinGPerKg', 'Protein (g/kg/day)', 'analysis', { type: 'number', min: 0.6, max: 2 }, 'O', {
      unit: 'g/kg/d',
      helpText: 'Default 0.83 (ICMR-NIN 2020)',
    }),
    computedField('proteinTarget', 'Protein target', 'analysis', 'protein_target', 'g/d', 0, 500),
    computedField('fluid', 'Fluid', 'analysis', 'fluid', 'mL/d', 0, 10000),
    // ── assessment and plan (common core) ──
    shared('core.impression', { label: 'Nutrition assessment' }),
    shared('core.diagnoses', { obligation: 'R' }),
    shared('core.plan'),
    shared('core.followUp', { obligation: 'R' }),
  ],
};
