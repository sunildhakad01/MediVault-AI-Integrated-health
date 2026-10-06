import { any, eq, exists, isIn, type Rule } from '../fields/rules.ts';
import type { ColumnSpec, FieldDefinition, FormDefinition, Obligation, ValueSpec } from '../fields/types.ts';
import {
  AXIAL_JOINTS,
  AXIAL_MUSCLE_GROUPS,
  ASSISTANCE_LEVELS,
  DERMATOMES,
  END_FEELS,
  JOINT_IDS,
  JOINTS,
  LIMB_SIDES,
  MAS_GRADES,
  MMT_GRADES,
  MODALITIES,
  MOVEMENTS,
  MUSCLE_GROUPS,
  PRECAUTIONS,
  PRECAUTION_REGIONS,
  RED_FLAGS,
  RED_FLAG_DECISIONS,
  RED_FLAG_LABELS,
  REFLEXES,
  REFLEX_GRADES,
  SENSATION,
  SPECIAL_TEST_REGIONS,
  SPECIAL_TEST_RESULTS,
  WALKING_AIDS,
  WEIGHT_BEARING,
  YELLOW_FLAGS,
} from '../physio/constants.ts';
import { GENERAL_ENCOUNTER } from './general.ts';

// PHYSIOTHERAPY workspace encounter form (brief §7.5 intake, examination, outcome measures and
// sessions). The first visit is the assessment; follow-up encounters are treatment sessions.
// Outcome-measure totals are entered as scores (item-level administration arrives with the
// instrument registry); numeric measures are stored as observations so progress can be
// charted over sessions. ROM, strength and tone are tables of structured rows.

const shared = (id: string, patch: Partial<FieldDefinition> = {}): FieldDefinition => {
  const f = GENERAL_ENCOUNTER.fields.find((x) => x.id === id);
  if (!f) throw new Error(`physiotherapy form: no shared field ${id}`);
  return { ...f, ...patch };
};

const controlFor = (v: ValueSpec): FieldDefinition['control'] => {
  switch (v.type) {
    case 'number':
      return 'number-unit';
    case 'multi':
      return 'chips';
    case 'enum':
      return 'segmented';
    case 'tri-state':
      return 'tri-state';
    case 'date':
      return 'date';
    case 'boolean':
      return 'toggle';
    case 'rows':
      return 'rows';
    case 'diagram':
      return 'diagram';
    default:
      return 'free-text';
  }
};

const p = (
  id: string,
  label: string,
  section: string,
  value: ValueSpec,
  obligation: Obligation,
  extra: Partial<FieldDefinition> = {},
): FieldDefinition => ({
  id: `physio.${id}`,
  label,
  workspace: 'PHYSIOTHERAPY',
  section,
  control: controlFor(value),
  value,
  obligation,
  provenance:
    value.type === 'text' || value.type === 'number' || value.type === 'rows' || value.type === 'diagram'
      ? 'P6_AUTHORED'
      : 'P5_SELECTED',
  storage:
    value.type === 'number' && !extra.computed
      ? { kind: 'observation', code: `LOCAL:physio.${id}` }
      : { kind: 'json', table: 'encounter_sections', path: `physio.${id}`, schemaVersion: 1 },
  editable: true,
  ...extra,
});

const NEW: Rule = eq('encounter.type', 'NEW');
const SESSION: Rule = isIn('encounter.type', ['FOLLOW_UP', 'TELE']);
const older65: Rule = { op: 'gte', left: { patient: 'ageYears' }, right: { value: 65 } };
const ambulatory: Rule = eq('physio.ambulatoryComplaint', true);
const radicular: Rule = isIn('physio.radiating', ['RADICULAR']);
export const redFlagPositive: Rule = any(...RED_FLAGS.map((f) => eq(`physio.redFlag.${f}`, 'YES')));

const side = (axialColumn: string, axial: readonly string[]): ColumnSpec => ({
  id: 'side',
  label: 'Side',
  value: { type: 'enum', values: LIMB_SIDES },
  requiredUnless: { column: axialColumn, values: axial },
  forbiddenWhen: { column: axialColumn, values: axial },
});
const MOVEMENTS_BY_JOINT = Object.fromEntries(JOINT_IDS.map((j) => [j, JOINTS[j].movements as readonly string[]]));
const NON_WB_PRECAUTIONS = PRECAUTIONS.filter((x) => x !== 'WEIGHT_BEARING');

export const PHYSIO_ENCOUNTER: FormDefinition = {
  id: 'physio.encounter',
  version: 1,
  workspace: 'PHYSIOTHERAPY',
  fields: [
    // ── intake ──
    shared('core.complaint', { label: 'Presenting problem', section: 'intake' }),
    p('referralDiagnosis', 'Referral diagnosis', 'intake', { type: 'text', maxLength: 300 }, 'R'),
    p('referralDate', 'Referral date', 'intake', { type: 'date' }, 'R'),
    p(
      'mechanism',
      'Mechanism',
      'intake',
      { type: 'enum', values: ['INSIDIOUS', 'TRAUMA', 'POST_SURGICAL', 'OVERUSE', 'OTHER'] },
      'R',
    ),
    p('onsetDate', 'Injury / surgery date', 'intake', { type: 'date' }, 'C', {
      condition: isIn('physio.mechanism', ['TRAUMA', 'POST_SURGICAL']),
    }),
    p('mechanismDetails', 'How it started', 'intake', { type: 'text', maxLength: 500 }, 'R'),
    p('previousEpisodes', 'Previous episodes', 'intake', { type: 'text', maxLength: 500 }, 'R'),
    p('functionalLimitations', 'Functional limitations', 'intake', { type: 'text', maxLength: 1000 }, 'C', {
      condition: NEW,
    }),
    p('activityRestrictions', 'Activity restrictions', 'intake', { type: 'text', maxLength: 500 }, 'R'),
    p('premorbidFunction', 'Premorbid function and mobility', 'intake', { type: 'text', maxLength: 500 }, 'R'),
    p('adl', 'ADL / IADL', 'intake', { type: 'text', maxLength: 500 }, 'R'),
    p(
      'homeEnvironment',
      'Home environment',
      'intake',
      {
        type: 'multi',
        values: [
          'STEPS_AT_ENTRANCE',
          'STAIRS_INSIDE',
          'RAILS',
          'INDIAN_TOILET',
          'WESTERN_TOILET',
          'GRAB_BARS',
          'SLIPPERY_FLOOR',
          'FLOOR_SITTING',
        ],
      },
      'R',
    ),
    p('equipment', 'Equipment and aids at home', 'intake', { type: 'text', maxLength: 300 }, 'R'),
    p('caregiver', 'Caregiver available', 'intake', { type: 'enum', values: ['YES', 'PARTLY', 'NO'] }, 'R'),
    p('occupation', 'Occupation and work demands', 'intake', { type: 'text', maxLength: 300 }, 'R'),
    p('returnToWorkGoal', 'Return-to-work goal', 'intake', { type: 'text', maxLength: 300 }, 'C', {
      condition: exists('physio.occupation'),
    }),
    p(
      'sportLevel',
      'Sport level',
      'intake',
      { type: 'enum', values: ['NONE', 'RECREATIONAL', 'COMPETITIVE', 'ELITE'] },
      'R',
    ),
    p('returnToSportGoal', 'Return-to-sport goal', 'intake', { type: 'text', maxLength: 300 }, 'C', {
      condition: isIn('physio.sportLevel', ['RECREATIONAL', 'COMPETITIVE', 'ELITE']),
    }),
    p(
      'fallsHistory',
      'Falls in the last 12 months',
      'intake',
      { type: 'number', min: 0, max: 100, integer: true },
      'C',
      {
        unit: '{falls}',
        condition: older65,
        helpText: 'Required from age 65',
      },
    ),
    p('fearOfFalling', 'Fear of falling', 'intake', { type: 'enum', values: ['NONE', 'SOME', 'MARKED'] }, 'C', {
      condition: older65,
      helpText: 'Required from age 65',
    }),
    p('communicationCognition', 'Communication and cognition', 'intake', { type: 'text', maxLength: 300 }, 'R'),
    p(
      'goals',
      'Patient goals (SMART)',
      'intake',
      {
        type: 'rows',
        maxRows: 6,
        columns: [
          { id: 'goal', label: 'Goal', value: { type: 'text', maxLength: 300 }, required: true },
          { id: 'targetDate', label: 'Target date', value: { type: 'date' } },
          { id: 'status', label: 'Status', value: { type: 'enum', values: ['NOT_STARTED', 'PARTLY_MET', 'MET'] } },
        ],
      },
      'C',
      { condition: NEW, helpText: 'Set at the assessment; update their status at sessions' },
    ),
    // ── safety: precautions, red and yellow flags ──
    p(
      'precautions',
      'Precautions and contraindications',
      'safety',
      {
        type: 'rows',
        maxRows: 10,
        exclusive: { column: 'type', value: 'NONE' },
        unique: ['type', 'region', 'side'],
        columns: [
          { id: 'type', label: 'Precaution', value: { type: 'enum', values: PRECAUTIONS }, required: true },
          {
            id: 'weightBearing',
            label: 'Weight-bearing',
            value: { type: 'enum', values: WEIGHT_BEARING },
            requiredWhen: { column: 'type', values: ['WEIGHT_BEARING'] },
            forbiddenWhen: { column: 'type', values: NON_WB_PRECAUTIONS },
          },
          {
            id: 'weightBearingPct',
            label: 'Partial weight-bearing %',
            value: { type: 'number', min: 1, max: 99, integer: true },
            requiredWhen: { column: 'weightBearing', values: ['PWB'] },
            forbiddenWhen: { column: 'weightBearing', values: ['NWB', 'TTWB', 'WBAT', 'FWB'] },
          },
          {
            id: 'region',
            label: 'Region',
            value: { type: 'enum', values: PRECAUTION_REGIONS },
            requiredWhen: { column: 'type', values: ['ROM_RESTRICTION', 'RECENT_GRAFT', 'WEIGHT_BEARING'] },
            forbiddenWhen: { column: 'type', values: ['NONE'] },
          },
          {
            id: 'side',
            label: 'Side',
            value: { type: 'enum', values: ['LEFT', 'RIGHT', 'BILATERAL'] },
            forbiddenWhen: { column: 'type', values: ['NONE'] },
          },
          {
            id: 'details',
            label: 'Details',
            value: { type: 'text', maxLength: 300 },
            requiredWhen: { column: 'type', values: ['ROM_RESTRICTION'] },
          },
          { id: 'until', label: 'Until', value: { type: 'date' }, forbiddenWhen: { column: 'type', values: ['NONE'] } },
        ],
      },
      'C',
      {
        condition: NEW,
        helpText: 'Required at the assessment; carried to every session. Choose "None" if there are none.',
      },
    ),
    ...RED_FLAGS.map((f) =>
      p(`redFlag.${f}`, RED_FLAG_LABELS[f], 'safety', { type: 'tri-state' }, 'C', { condition: NEW }),
    ),
    p('redFlagDecision', 'Decision after a red flag', 'safety', { type: 'enum', values: RED_FLAG_DECISIONS }, 'C', {
      condition: redFlagPositive,
      helpText: 'Required when any red flag is present; publishing the exercise plan waits for it',
    }),
    p(
      'redFlagRationale',
      'Referral made / rationale for continuing',
      'safety',
      { type: 'text', maxLength: 1000 },
      'C',
      {
        condition: isIn('physio.redFlagDecision', ['REFERRED_CONTINUE_WITH_PRECAUTIONS', 'CLEARED_AFTER_ASSESSMENT']),
      },
    ),
    p('yellowFlags', 'Yellow flags', 'safety', { type: 'multi', values: ['NONE_IDENTIFIED', ...YELLOW_FLAGS] }, 'R'),
    // ── pain ──
    p('bodyChart', 'Body chart', 'pain', { type: 'diagram', diagram: 'physio.bodychart' }, 'C', {
      condition: NEW,
      helpText: 'Mark where the symptoms are; paired regions need a side',
    }),
    shared('vitals.pain', { section: 'pain', label: 'Pain now (NPRS 0–10)', obligation: 'R' }),
    p(
      'painWorst',
      'Worst pain in the last 24 h (NPRS)',
      'pain',
      { type: 'number', min: 0, max: 10, integer: true },
      'R',
      {
        unit: '{score}',
        control: 'nrs',
      },
    ),
    p(
      'painBest',
      'Least pain in the last 24 h (NPRS)',
      'pain',
      { type: 'number', min: 0, max: 10, integer: true },
      'R',
      {
        unit: '{score}',
        control: 'nrs',
      },
    ),
    p(
      'painType',
      'Pain type',
      'pain',
      { type: 'multi', values: ['SHARP', 'DULL_ACHE', 'BURNING', 'THROBBING', 'SHOOTING', 'CRAMPING', 'TINGLING'] },
      'R',
    ),
    p(
      'painPattern',
      '24-hour pattern',
      'pain',
      { type: 'enum', values: ['MORNING_WORSE', 'EVENING_WORSE', 'CONSTANT', 'INTERMITTENT', 'ACTIVITY_DEPENDENT'] },
      'R',
    ),
    p('aggravating', 'Aggravating factors', 'pain', { type: 'text', maxLength: 300 }, 'R'),
    p('easing', 'Easing factors', 'pain', { type: 'text', maxLength: 300 }, 'R'),
    p('nightPain', 'Night pain', 'pain', { type: 'tri-state' }, 'R'),
    p('radiating', 'Radiating symptoms', 'pain', { type: 'enum', values: ['NONE', 'REFERRED', 'RADICULAR'] }, 'R'),
    // ── examination ──
    p('posture', 'Posture and alignment', 'examination', { type: 'text', maxLength: 500 }, 'R'),
    p('ambulatoryComplaint', 'Walking or mobility is part of the problem', 'examination', { type: 'boolean' }, 'R'),
    p('gaitDeviations', 'Gait deviations', 'examination', { type: 'text', maxLength: 500 }, 'C', {
      condition: ambulatory,
    }),
    p('walkingAid', 'Walking aid', 'examination', { type: 'enum', values: WALKING_AIDS }, 'C', {
      condition: ambulatory,
    }),
    p('assistance', 'Assistance level', 'examination', { type: 'enum', values: ASSISTANCE_LEVELS }, 'C', {
      condition: ambulatory,
    }),
    p('tenMwtDistance', '10MWT timed distance', 'examination', { type: 'number', min: 1, max: 20 }, 'O', {
      unit: 'm',
      helpText: 'The timed middle segment',
    }),
    p('tenMwtTime', '10MWT time', 'examination', { type: 'number', min: 0.5, max: 600 }, 'O', { unit: 's' }),
    {
      ...p('gaitSpeed', 'Gait speed', 'examination', { type: 'number', min: 0, max: 20 }, 'O', {
        unit: 'm/s',
        computed: 'gait_speed',
        provenance: 'P2_COMPUTED',
        provenanceSource: 'calc:gait_speed@1',
        editable: false,
      }),
      storage: { kind: 'observation', code: 'LOCAL:physio.gaitSpeed' },
    },
    p('cadence', 'Cadence', 'examination', { type: 'number', min: 1, max: 300, integer: true }, 'O', { unit: '/min' }),
    p(
      'rom',
      'Range of motion (goniometry)',
      'examination',
      {
        type: 'rows',
        maxRows: 40,
        unique: ['joint', 'movement', 'side'],
        columns: [
          { id: 'joint', label: 'Joint', value: { type: 'enum', values: JOINT_IDS }, required: true },
          {
            id: 'movement',
            label: 'Movement',
            value: { type: 'enum', values: MOVEMENTS },
            required: true,
            allowedBy: { column: 'joint', map: MOVEMENTS_BY_JOINT },
          },
          side('joint', AXIAL_JOINTS),
          {
            id: 'active',
            label: 'Active',
            unit: 'deg',
            value: { type: 'number', min: -30, max: 200, integer: true },
            required: true,
          },
          {
            id: 'passive',
            label: 'Passive',
            unit: 'deg',
            value: { type: 'number', min: -30, max: 200, integer: true },
          },
          { id: 'endFeel', label: 'End-feel', value: { type: 'enum', values: END_FEELS } },
          { id: 'painful', label: 'Painful', value: { type: 'boolean' } },
        ],
      },
      'C',
      { condition: NEW, helpText: 'Involved joints, active and passive' },
    ),
    p(
      'mmt',
      'Manual muscle testing (0–5)',
      'examination',
      {
        type: 'rows',
        maxRows: 40,
        unique: ['group', 'side'],
        columns: [
          { id: 'group', label: 'Muscle group', value: { type: 'enum', values: MUSCLE_GROUPS }, required: true },
          side('group', AXIAL_MUSCLE_GROUPS),
          { id: 'grade', label: 'Grade', value: { type: 'enum', values: MMT_GRADES }, required: true },
          { id: 'painful', label: 'Painful', value: { type: 'boolean' } },
        ],
      },
      'C',
      { condition: NEW, helpText: 'Involved region, both sides' },
    ),
    p('involvedSide', 'Involved side', 'examination', { type: 'enum', values: LIMB_SIDES }, 'O'),
    p('gripLeft', 'Grip strength (left)', 'examination', { type: 'number', min: 0, max: 100 }, 'O', { unit: 'kg' }),
    p('gripRight', 'Grip strength (right)', 'examination', { type: 'number', min: 0, max: 100 }, 'O', { unit: 'kg' }),
    {
      ...p('gripLsi', 'Grip limb symmetry index', 'examination', { type: 'number', min: 0, max: 1000 }, 'O', {
        unit: '%',
        computed: 'lsi_pct',
        provenance: 'P2_COMPUTED',
        provenanceSource: 'calc:lsi_pct@1',
        editable: false,
        helpText: 'Involved ÷ uninvolved',
      }),
      storage: { kind: 'json', table: 'encounter_sections', path: 'physio.gripLsi', schemaVersion: 1 },
    },
    p('muscleLength', 'Muscle length / flexibility', 'examination', { type: 'text', maxLength: 500 }, 'R'),
    p(
      'girth',
      'Limb girth',
      'examination',
      {
        type: 'rows',
        maxRows: 10,
        columns: [
          { id: 'landmark', label: 'Landmark', value: { type: 'text', maxLength: 80 }, required: true },
          { id: 'side', label: 'Side', value: { type: 'enum', values: LIMB_SIDES }, required: true },
          { id: 'cm', label: 'Girth', unit: 'cm', value: { type: 'number', min: 1, max: 200 }, required: true },
        ],
      },
      'O',
    ),
    p('jointPlay', 'Joint play / accessory movement', 'examination', { type: 'text', maxLength: 500 }, 'O'),
    p(
      'specialTests',
      'Special tests',
      'examination',
      {
        type: 'rows',
        maxRows: 20,
        columns: [
          { id: 'region', label: 'Region', value: { type: 'enum', values: SPECIAL_TEST_REGIONS }, required: true },
          { id: 'test', label: 'Test', value: { type: 'text', maxLength: 80 }, required: true },
          { id: 'side', label: 'Side', value: { type: 'enum', values: [...LIMB_SIDES, 'BILATERAL'] } },
          { id: 'result', label: 'Result', value: { type: 'enum', values: SPECIAL_TEST_RESULTS }, required: true },
        ],
      },
      'R',
    ),
    p('balance', 'Balance findings', 'examination', { type: 'text', maxLength: 500 }, 'C', {
      condition: any(older65, { op: 'gte', left: { field: 'physio.fallsHistory' }, right: { value: 1 } }),
      helpText: 'Required when falls risk is present (age ≥ 65 or a fall in the last year)',
    }),
    p('exerciseTesting', 'Exercise testing done', 'examination', { type: 'boolean' }, 'O'),
    shared('vitals.pulse', { section: 'examination', obligation: 'C', condition: eq('physio.exerciseTesting', true) }),
    shared('vitals.bpSystolic', {
      section: 'examination',
      obligation: 'C',
      condition: eq('physio.exerciseTesting', true),
    }),
    shared('vitals.bpDiastolic', {
      section: 'examination',
      obligation: 'C',
      condition: eq('physio.exerciseTesting', true),
    }),
    p('spo2', 'SpO₂ during exercise', 'examination', { type: 'number', min: 50, max: 100, integer: true }, 'C', {
      unit: '%',
      condition: eq('physio.exerciseTesting', true),
    }),
    p(
      'rpe',
      'Rate of perceived exertion (0–10)',
      'examination',
      { type: 'number', min: 0, max: 10, integer: true },
      'C',
      {
        unit: '{score}',
        condition: eq('physio.exerciseTesting', true),
      },
    ),
    // ── neurological screen ──
    p(
      'dermatomes',
      'Dermatomes (sensation)',
      'neuro',
      {
        type: 'rows',
        maxRows: 24,
        unique: ['level', 'side'],
        columns: [
          { id: 'level', label: 'Level', value: { type: 'enum', values: DERMATOMES }, required: true },
          { id: 'side', label: 'Side', value: { type: 'enum', values: LIMB_SIDES }, required: true },
          { id: 'sensation', label: 'Sensation', value: { type: 'enum', values: SENSATION }, required: true },
        ],
      },
      'C',
      { condition: radicular, helpText: 'Required with radicular symptoms' },
    ),
    p(
      'reflexes',
      'Reflexes (0–4+)',
      'neuro',
      {
        type: 'rows',
        maxRows: 10,
        unique: ['reflex', 'side'],
        columns: [
          { id: 'reflex', label: 'Reflex', value: { type: 'enum', values: REFLEXES }, required: true },
          { id: 'side', label: 'Side', value: { type: 'enum', values: LIMB_SIDES }, required: true },
          { id: 'grade', label: 'Grade', value: { type: 'enum', values: REFLEX_GRADES }, required: true },
        ],
      },
      'C',
      { condition: radicular },
    ),
    p(
      'tone',
      'Tone (Modified Ashworth)',
      'neuro',
      {
        type: 'rows',
        maxRows: 20,
        unique: ['muscle', 'side'],
        columns: [
          { id: 'muscle', label: 'Muscle', value: { type: 'text', maxLength: 60 }, required: true },
          { id: 'side', label: 'Side', value: { type: 'enum', values: LIMB_SIDES }, required: true },
          { id: 'grade', label: 'MAS grade', value: { type: 'enum', values: MAS_GRADES }, required: true },
        ],
      },
      'O',
    ),
    // ── outcome measures (totals; item-level administration with the instrument registry) ──
    p(
      'psfs',
      'Patient-Specific Functional Scale',
      'outcomes',
      {
        type: 'rows',
        maxRows: 5,
        unique: ['activity'],
        columns: [
          { id: 'activity', label: 'Activity', value: { type: 'text', maxLength: 100 }, required: true },
          {
            id: 'score',
            label: 'Score (0–10)',
            value: { type: 'number', min: 0, max: 10, integer: true },
            required: true,
          },
        ],
      },
      'R',
      { helpText: 'Activities the patient finds difficult, 0 = unable, 10 = as before' },
    ),
    p('lefs', 'LEFS total', 'outcomes', { type: 'number', min: 0, max: 80, integer: true }, 'O', { unit: '{score}' }),
    ...(['Pain', 'Symptoms', 'Adl', 'Sport', 'Qol'] as const).flatMap((s) => [
      p(
        `koos${s}`,
        `KOOS ${s === 'Adl' ? 'ADL' : s === 'Qol' ? 'QoL' : s.toLowerCase()} (0–100)`,
        'outcomes',
        { type: 'number', min: 0, max: 100 },
        'O',
        {
          unit: '{score}',
        },
      ),
    ]),
    ...(['Pain', 'Symptoms', 'Adl', 'Sport', 'Qol'] as const).flatMap((s) => [
      p(
        `hoos${s}`,
        `HOOS ${s === 'Adl' ? 'ADL' : s === 'Qol' ? 'QoL' : s.toLowerCase()} (0–100)`,
        'outcomes',
        { type: 'number', min: 0, max: 100 },
        'O',
        {
          unit: '{score}',
        },
      ),
    ]),
    p('berg', 'Berg Balance Scale', 'outcomes', { type: 'number', min: 0, max: 56, integer: true }, 'O', {
      unit: '{score}',
      helpText: '< 45: fall risk (information only)',
    }),
    p('tug', 'Timed Up and Go', 'outcomes', { type: 'number', min: 1, max: 600 }, 'O', {
      unit: 's',
      helpText: '≥ 13.5 s: fall risk in community-dwelling older adults (information only)',
    }),
    p('sixMwt', '6-minute walk distance', 'outcomes', { type: 'number', min: 0, max: 1500 }, 'O', { unit: 'm' }),
    p('sts30', '30-second sit-to-stand', 'outcomes', { type: 'number', min: 0, max: 60, integer: true }, 'O', {
      unit: '{repetitions}',
    }),
    p('barthel', 'Barthel Index', 'outcomes', { type: 'number', min: 0, max: 100, integer: true }, 'O', {
      unit: '{score}',
    }),
    // ── session (follow-up visits) ──
    p('sessionTreatment', 'Treatment delivered', 'session', { type: 'text', maxLength: 1000 }, 'C', {
      condition: SESSION,
    }),
    p(
      'sessionModalities',
      'Modalities used',
      'session',
      {
        type: 'rows',
        maxRows: 10,
        columns: [
          { id: 'type', label: 'Modality', value: { type: 'enum', values: MODALITIES }, required: true },
          { id: 'parameters', label: 'Parameters', value: { type: 'text', maxLength: 200 }, required: true },
          { id: 'durationMin', label: 'Minutes', value: { type: 'number', min: 1, max: 120, integer: true } },
        ],
      },
      'O',
    ),
    p('sessionExercises', 'Exercises done in the session', 'session', { type: 'text', maxLength: 1000 }, 'R'),
    p('sessionResponse', 'Response to treatment', 'session', { type: 'text', maxLength: 1000 }, 'C', {
      condition: SESSION,
    }),
    p('adherence', 'Home programme adherence', 'session', { type: 'number', min: 0, max: 100, integer: true }, 'R', {
      unit: '%',
      helpText: 'From the patient’s log and report',
    }),
    p('goalProgress', 'Progress towards goals', 'session', { type: 'text', maxLength: 1000 }, 'R'),
    p(
      'returnToWork',
      'Return to work',
      'session',
      { type: 'enum', values: ['NOT_APPLICABLE', 'OFF_WORK', 'MODIFIED_DUTIES', 'FULL_DUTIES'] },
      'O',
    ),
    p(
      'returnToSport',
      'Return to sport',
      'session',
      { type: 'enum', values: ['NOT_APPLICABLE', 'NOT_TRAINING', 'MODIFIED_TRAINING', 'FULL_TRAINING', 'COMPETING'] },
      'O',
    ),
    // ── impression and plan (common core) ──
    shared('core.impression', { label: 'Physiotherapy impression' }),
    shared('core.diagnoses', { obligation: 'R' }),
    shared('core.plan'),
    shared('core.followUp', { obligation: 'R' }),
  ],
};

/** The red flags marked YES in a set of values. */
export const positiveRedFlags = (values: Readonly<Record<string, unknown>>) =>
  RED_FLAGS.filter((f) => values[`physio.redFlag.${f}`] === 'YES');
