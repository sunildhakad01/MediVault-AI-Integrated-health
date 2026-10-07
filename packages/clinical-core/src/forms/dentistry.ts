import { eq, type Rule } from '../fields/rules.ts';
import type { FieldDefinition, FormDefinition, Obligation, ValueSpec } from '../fields/types.ts';
import { FDI_TEETH } from '../dental/notation.ts';
import {
  ANTIRESORPTIVES,
  CHEWED_PRODUCTS,
  HABIT_PRODUCTS,
  HABIT_STATUS,
  HABITS_POSITIVE,
  MUCOSAL_FINDINGS,
  MUCOSAL_REGIONS,
  SPACE_INFECTION,
  STORAGE_MEDIA,
  UNPAIRED_MUCOSA,
} from '../dental/history.ts';
import { GENERAL_ENCOUNTER } from './general.ts';

// DENTISTRY workspace encounter form (brief §7.3). The odontogram, the periodontal chart and
// the procedures are not fields: they are their own versioned records, edited in their steps.
// This form holds the history (complaint keyed to teeth, pain, the space-infection escalation,
// trauma), the habit module (which makes the oral cancer / OSMF screen mandatory), medical
// flags, the clinician's periodontal diagnosis, the diagnosis and plan, and the instructions
// printed on the Dental Rx. Weight becomes required when local anaesthetic is recorded (the
// API adds the `dental.laRecorded` fact from the visit's procedures).

const shared = (id: string, patch: Partial<FieldDefinition> = {}): FieldDefinition => {
  const f = GENERAL_ENCOUNTER.fields.find((x) => x.id === id);
  if (!f) throw new Error(`dentistry form: no shared field ${id}`);
  return { ...f, ...patch };
};

const CONTROL: Record<ValueSpec['type'], FieldDefinition['control']> = {
  number: 'number-unit',
  multi: 'chips',
  enum: 'segmented',
  boolean: 'toggle',
  'tri-state': 'tri-state',
  rows: 'rows',
  diagram: 'diagram',
  date: 'date',
  text: 'free-text',
} as Record<ValueSpec['type'], FieldDefinition['control']>;

const d = (
  id: string,
  label: string,
  section: string,
  value: ValueSpec,
  obligation: Obligation,
  extra: Partial<FieldDefinition> = {},
): FieldDefinition => ({
  id: `dental.${id}`,
  label,
  workspace: 'DENTISTRY',
  section,
  control: CONTROL[value.type] ?? 'free-text',
  value,
  obligation,
  provenance:
    value.type === 'enum' || value.type === 'multi' || value.type === 'boolean' || value.type === 'tri-state'
      ? 'P5_SELECTED'
      : 'P6_AUTHORED',
  storage:
    value.type === 'number'
      ? { kind: 'observation', code: `LOCAL:dental.${id}` }
      : { kind: 'json', table: 'encounter_sections', path: `dental.${id}`, schemaVersion: 1 },
  editable: true,
  ...extra,
});
const tri: ValueSpec = { type: 'tri-state' };
const txt = (max: number): ValueSpec => ({ type: 'text', maxLength: max });
const YES = (id: string): Rule => eq(`dental.${id}`, 'YES');
const TEETH = FDI_TEETH.map(String);

export const DENTAL_ENCOUNTER: FormDefinition = {
  id: 'dental.encounter',
  version: 1,
  workspace: 'DENTISTRY',
  fields: [
    // ── history ──
    shared('core.complaint', { label: 'Chief complaint', section: 'history' }),
    d(
      'complaintTeeth',
      'Teeth concerned',
      'history',
      {
        type: 'rows',
        maxRows: 8,
        unique: ['tooth'],
        columns: [{ id: 'tooth', label: 'Tooth (FDI)', value: { type: 'enum', values: TEETH }, required: true }],
      },
      'M',
      { helpText: 'Key the complaint to the tooth or teeth' },
    ),
    shared('core.complaint.durationDays', { section: 'history', obligation: 'R' }),
    d('painOnset', 'Pain', 'history', { type: 'enum', values: ['SPONTANEOUS', 'PROVOKED', 'BOTH', 'NO_PAIN'] }, 'R'),
    d('thermal', 'Thermal sensitivity', 'history', tri, 'R'),
    d('lingering', 'Lingers more than 30 seconds', 'history', tri, 'C', { condition: YES('thermal') }),
    d('biting', 'Pain on biting', 'history', tri, 'R'),
    d('percussion', 'Tender to percussion', 'history', tri, 'R'),
    d('localised', 'Pain can be localised', 'history', tri, 'R'),
    d('swelling', 'Swelling', 'history', tri, 'R'),
    d('trismus', 'Trismus', 'history', tri, 'R'),
    d('dysphagia', 'Difficulty swallowing', 'history', tri, 'R'),
    d('escalation', 'Escalation taken (airway, referral, admission)', 'history', txt(500), 'C', {
      condition: SPACE_INFECTION,
      helpText: 'Swelling with trismus or difficulty swallowing',
    }),
    // ── trauma ──
    d('trauma', 'Dental trauma', 'trauma', { type: 'boolean' }, 'R'),
    d('avulsion', 'Avulsion', 'trauma', tri, 'C', { condition: eq('dental.trauma', true) }),
    d(
      'avulsionDryMinutes',
      'Dry time before replantation or storage',
      'trauma',
      { type: 'number', min: 0, max: 10080 },
      'C',
      {
        unit: 'min',
        condition: YES('avulsion'),
        helpText: 'Record first',
      },
    ),
    d('storageMedium', 'Storage medium', 'trauma', { type: 'enum', values: STORAGE_MEDIA }, 'C', {
      condition: YES('avulsion'),
    }),
    d('timeSinceInjuryHours', 'Time since injury', 'trauma', { type: 'number', min: 0, max: 8760 }, 'C', {
      unit: 'h',
      condition: eq('dental.trauma', true),
    }),
    d('mechanism', 'Mechanism of injury', 'trauma', txt(300), 'C', { condition: eq('dental.trauma', true) }),
    d(
      'tetanus',
      'Tetanus status',
      'trauma',
      { type: 'enum', values: ['UP_TO_DATE', 'NOT_UP_TO_DATE', 'UNKNOWN'] },
      'C',
      {
        condition: eq('dental.trauma', true),
      },
    ),
    // ── habits (always asked) ──
    d('habitsScreen', 'Tobacco, areca nut and alcohol', 'habits', { type: 'enum', values: ['NONE', 'PRESENT'] }, 'M', {
      helpText:
        'Ask about khaini, gutkha, zarda, mawa, pan masala, areca nut, betel quid, bidi, cigarettes, reverse smoking and alcohol',
    }),
    d(
      'habits',
      'Habits',
      'habits',
      {
        type: 'rows',
        maxRows: 13,
        unique: ['product', 'otherName'],
        columns: [
          { id: 'product', label: 'Product', value: { type: 'enum', values: HABIT_PRODUCTS }, required: true },
          {
            id: 'otherName',
            label: 'Which product',
            value: { type: 'text', maxLength: 60 },
            requiredWhen: { column: 'product', values: ['OTHER'] },
            forbiddenWhen: { column: 'product', values: HABIT_PRODUCTS.filter((x) => x !== 'OTHER') },
          },
          { id: 'status', label: 'Current or past', value: { type: 'enum', values: HABIT_STATUS }, required: true },
          {
            id: 'perDay',
            label: 'Per day',
            unit: '{units}',
            value: { type: 'number', min: 0, max: 200 },
            required: true,
          },
          { id: 'years', label: 'Years of use', value: { type: 'number', min: 0, max: 90 }, required: true },
          {
            id: 'quidSite',
            label: 'Where the quid is kept',
            value: { type: 'text', maxLength: 60 },
            forbiddenWhen: { column: 'product', values: HABIT_PRODUCTS.filter((x) => !CHEWED_PRODUCTS.includes(x)) },
          },
          {
            id: 'retentionMinutes',
            label: 'Retention time',
            unit: 'min',
            value: { type: 'number', min: 0, max: 1440 },
            forbiddenWhen: { column: 'product', values: HABIT_PRODUCTS.filter((x) => !CHEWED_PRODUCTS.includes(x)) },
          },
        ],
      },
      'C',
      { condition: HABITS_POSITIVE, helpText: 'Alcohol per day in units; tobacco in sticks or quids' },
    ),
    // ── oral cancer / OSMF screen (mandatory with positive habits) ──
    d('mucosaExam', 'Oral mucosa', 'mucosa', { type: 'enum', values: ['NO_ABNORMALITY', 'ABNORMALITY_FOUND'] }, 'C', {
      condition: HABITS_POSITIVE,
    }),
    d(
      'mucosaFindings',
      'Mucosal findings',
      'mucosa',
      {
        type: 'rows',
        maxRows: 12,
        columns: [
          { id: 'region', label: 'Region', value: { type: 'enum', values: MUCOSAL_REGIONS }, required: true },
          {
            id: 'side',
            label: 'Side',
            value: { type: 'enum', values: ['LEFT', 'RIGHT', 'BILATERAL'] },
            requiredUnless: { column: 'region', values: UNPAIRED_MUCOSA },
            forbiddenWhen: { column: 'region', values: UNPAIRED_MUCOSA },
          },
          { id: 'finding', label: 'Finding', value: { type: 'enum', values: MUCOSAL_FINDINGS }, required: true },
          { id: 'sizeMm', label: 'Size', unit: 'mm', value: { type: 'number', min: 1, max: 100 } },
          { id: 'notes', label: 'Notes', value: { type: 'text', maxLength: 200 } },
        ],
      },
      'C',
      { condition: eq('dental.mucosaExam', 'ABNORMALITY_FOUND') },
    ),
    d('blanching', 'Mucosal blanching', 'mucosa', tri, 'C', { condition: HABITS_POSITIVE }),
    d('fibrousBands', 'Palpable fibrous bands', 'mucosa', tri, 'C', { condition: HABITS_POSITIVE }),
    d('mouthOpeningMm', 'Mouth opening (inter-incisal)', 'mucosa', { type: 'number', min: 0, max: 80 }, 'C', {
      unit: 'mm',
      condition: HABITS_POSITIVE,
    }),
    d(
      'tongueProtrusionMm',
      'Tongue protrusion beyond the incisors',
      'mucosa',
      { type: 'number', min: 0, max: 80 },
      'C',
      {
        unit: 'mm',
        condition: HABITS_POSITIVE,
      },
    ),
    // ── medical flags ──
    d('diabetes', 'Diabetes', 'medical', tri, 'R'),
    d('hba1c', 'HbA1c', 'medical', { type: 'number', min: 3, max: 20 }, 'C', { unit: '%', condition: YES('diabetes') }),
    d('cardiacEvent', 'Myocardial infarction or coronary stent', 'medical', tri, 'R'),
    d('cardiacEventDate', 'When', 'medical', { type: 'date' }, 'C', { condition: YES('cardiacEvent') }),
    d('ieProphylaxis', 'Infective endocarditis prophylaxis indicated', 'medical', tri, 'R'),
    d('anticoagulant', 'Anticoagulant or antiplatelet', 'medical', tri, 'R'),
    d('anticoagulantName', 'Which', 'medical', txt(120), 'C', { condition: YES('anticoagulant') }),
    d('inr', 'Latest INR', 'medical', { type: 'number', min: 0.5, max: 15 }, 'O', {
      unit: '{INR}',
      visibility: YES('anticoagulant'),
    }),
    d('antiresorptive', 'Bisphosphonate or denosumab', 'medical', tri, 'R'),
    d('antiresorptiveDrug', 'Route / drug', 'medical', { type: 'enum', values: ANTIRESORPTIVES }, 'C', {
      condition: YES('antiresorptive'),
    }),
    d('antiresorptiveMonths', 'Duration', 'medical', { type: 'number', min: 0, max: 600 }, 'C', {
      unit: 'mo',
      condition: YES('antiresorptive'),
    }),
    d('radiotherapy', 'Head and neck radiotherapy', 'medical', tri, 'R'),
    d('radiotherapyDetails', 'Site, dose and year', 'medical', txt(300), 'C', { condition: YES('radiotherapy') }),
    d('pregnant', 'Pregnant', 'medical', tri, 'R'),
    d('trimester', 'Trimester', 'medical', { type: 'enum', values: ['FIRST', 'SECOND', 'THIRD'] }, 'C', {
      condition: YES('pregnant'),
    }),
    d('laAllergy', 'Local anaesthetic allergy', 'medical', tri, 'R'),
    d('anxiety', 'Dental anxiety', 'medical', tri, 'R'),
    d('tmj', 'TMJ symptoms', 'medical', tri, 'R'),
    shared('vitals.weight', {
      section: 'medical',
      obligation: 'C',
      condition: eq('dental.laRecorded', true),
      helpText: 'Required when local anaesthetic is given (dose limit)',
    }),
    // ── periodontal diagnosis (the chart's suggestion is confirmed here) ──
    d('boneLossPercent', 'Radiographic bone loss (worst site)', 'perio', { type: 'number', min: 0, max: 100 }, 'O', {
      unit: '%',
    }),
    d(
      'teethLostPerio',
      'Teeth lost to periodontitis',
      'perio',
      { type: 'number', min: 0, max: 32, integer: true },
      'O',
    ),
    d(
      'perioStage',
      'Periodontitis stage (your diagnosis)',
      'perio',
      { type: 'enum', values: ['I', 'II', 'III', 'IV', 'NOT_APPLICABLE'] },
      'O',
    ),
    d('perioGrade', 'Periodontitis grade (your diagnosis)', 'perio', { type: 'enum', values: ['A', 'B', 'C'] }, 'O', {
      visibility: { op: 'in', left: { field: 'dental.perioStage' }, values: ['I', 'II', 'III', 'IV'] },
    }),
    // ── diagnosis and plan ──
    shared('core.diagnoses', { obligation: 'M' }),
    shared('core.plan'),
    // ── printed on the Dental Rx ──
    d('postOp', 'Post-operative instructions', 'advice', txt(1000), 'R'),
    d('diet', 'Dietary restrictions', 'advice', txt(500), 'O'),
    d('oralHygiene', 'Oral hygiene instructions', 'advice', txt(500), 'R'),
    shared('core.followUp', { section: 'followup', obligation: 'R' }),
  ],
};

/** Facts the rules read besides the form's own fields (the API adds them). */
export const dentalFacts = (laRecorded: boolean): Record<string, unknown> => ({ 'dental.laRecorded': laRecorded });
