import { any, eq, isIn, type Rule } from '../fields/rules.ts';
import type { FieldDefinition, FormDefinition, Obligation, ValueSpec } from '../fields/types.ts';
import {
  DELIVERY,
  FORMULATION_MODELS,
  HOMEWORK_COMPLETION,
  MODALITIES,
  RISK_DISCLOSURES,
  RISK_DISPOSITIONS,
  STAGES_OF_CHANGE,
} from '../psych/model.ts';
import { GENERAL_ENCOUNTER } from './general.ts';

// PSYCHOLOGY workspace encounter form (brief §7.4). The first encounter is intake and
// assessment; follow-ups are therapy sessions. Every encounter has a risk screen and a risk
// review; a risk trigger (PHQ-9 item 9 or EPDS item 10 above 0 in this encounter — a fact the
// API adds as `psych.riskTriggered` — or a recorded disclosure) makes the risk assessment and
// a disposition required. Psychotherapy process notes are NOT a field of this form: they are
// kept apart, encrypted, author-only (never in the signed record, timeline, PDFs or exports).

const shared = (id: string, patch: Partial<FieldDefinition> = {}): FieldDefinition => {
  const f = GENERAL_ENCOUNTER.fields.find((x) => x.id === id);
  if (!f) throw new Error(`psychology form: no shared field ${id}`);
  return { ...f, ...patch };
};

const ps = (
  id: string,
  label: string,
  section: string,
  value: ValueSpec,
  obligation: Obligation,
  extra: Partial<FieldDefinition> = {},
): FieldDefinition => ({
  id: `psych.${id}`,
  label,
  workspace: 'PSYCHOLOGY',
  section,
  control:
    value.type === 'number'
      ? 'number-unit'
      : value.type === 'multi'
        ? 'chips'
        : value.type === 'enum'
          ? 'segmented'
          : value.type === 'boolean'
            ? 'toggle'
            : value.type === 'date'
              ? 'date'
              : value.type === 'rows'
                ? 'rows'
                : 'free-text',
  value,
  obligation,
  provenance:
    value.type === 'enum' || value.type === 'multi' || value.type === 'boolean' ? 'P5_SELECTED' : 'P6_AUTHORED',
  storage:
    value.type === 'number'
      ? { kind: 'observation', code: `LOCAL:psych.${id}` }
      : { kind: 'json', table: 'encounter_sections', path: `psych.${id}`, schemaVersion: 1 },
  editable: true,
  ...extra,
});
const txt = (max: number): ValueSpec => ({ type: 'text', maxLength: max });

const INTAKE: Rule = eq('encounter.type', 'NEW');
const SESSION: Rule = isIn('encounter.type', ['FOLLOW_UP', 'TELE']);
/** The deterministic risk workflow (§7.4): an instrument risk item (API fact) or a disclosure. */
export const riskTriggered: Rule = any(
  eq('psych.riskTriggered', true),
  isIn('psych.riskDisclosures', [...RISK_DISCLOSURES]),
);
const TESTED: Rule = eq('psych.instrumentsAdministered', true);
const QUALITY = ['GOOD', 'ADEQUATE', 'POOR'] as const;

export const PSYCH_ENCOUNTER: FormDefinition = {
  id: 'psych.encounter',
  version: 1,
  workspace: 'PSYCHOLOGY',
  fields: [
    // ── intake ──
    shared('core.complaint', { label: 'Presenting problem (summary)', section: 'intake' }),
    ps('referralQuestion', 'Referral question', 'intake', txt(500), 'C', { condition: INTAKE }),
    ps('referrer', 'Referrer', 'intake', txt(200), 'R'),
    ps('problemFrequency', 'How often it happens', 'intake', txt(300), 'C', { condition: INTAKE }),
    ps('problemIntensity', 'How intense it is', 'intake', txt(300), 'C', { condition: INTAKE }),
    ps('problemDuration', 'How long it has gone on', 'intake', txt(300), 'C', { condition: INTAKE }),
    ps('functionalImpact', 'Impact on daily functioning', 'intake', txt(1000), 'C', { condition: INTAKE }),
    ps('abc', 'ABC functional analysis', 'intake', txt(1000), 'R'),
    ps('developmentalHistory', 'Developmental and attachment history', 'intake', txt(2000), 'R'),
    ps('education', 'Education and learning difficulties', 'intake', txt(500), 'R'),
    ps('occupation', 'Occupation', 'intake', txt(300), 'R'),
    ps('familyStructure', 'Family structure and dynamics', 'intake', txt(1000), 'R'),
    ps('culturalFormulation', 'Cultural formulation', 'intake', txt(1000), 'R'),
    ps('language', 'Preferred language', 'intake', txt(100), 'R'),
    ps('interpreterNeeded', 'Interpreter needed', 'intake', { type: 'boolean' }, 'R'),
    ps('coping', 'Coping and resilience', 'intake', txt(1000), 'R'),
    ps('previousTherapy', 'Previous therapy (modality, dose, response, ruptures)', 'intake', txt(1000), 'R'),
    ps(
      'clientGoals',
      'Client goals',
      'intake',
      {
        type: 'rows',
        maxRows: 8,
        columns: [
          { id: 'goal', label: 'Goal', value: { type: 'text', maxLength: 300 }, required: true },
          { id: 'targetDate', label: 'Target date', value: { type: 'date' } },
        ],
      },
      'C',
      { condition: INTAKE },
    ),
    ps('stageOfChange', 'Motivation / stage of change', 'intake', { type: 'enum', values: STAGES_OF_CHANGE }, 'R'),
    ps('strengths', 'Strengths and protective factors', 'intake', txt(1000), 'R'),
    ps('consentAssessment', 'Consent for assessment given', 'intake', { type: 'boolean' }, 'C', { condition: INTAKE }),
    // ── trauma and adversity (sensitive; collapsed by default) ──
    ps('traumaHistory', 'Trauma and adversity', 'trauma', txt(2000), 'R', {
      helpText: 'Sensitive — record only what is needed for the work',
    }),
    // ── assessment ──
    ps('behaviouralObservation', 'Behavioural observation', 'assessment', txt(1000), 'R'),
    ...(
      [
        ['mseAppearance', 'Appearance'],
        ['mseBehaviour', 'Behaviour'],
        ['mseSpeech', 'Speech'],
        ['mseMood', 'Mood (reported)'],
        ['mseAffect', 'Affect (observed)'],
        ['mseThought', 'Thought form and content'],
        ['msePerception', 'Perception'],
        ['mseCognition', 'Cognition'],
        ['mseInsight', 'Insight and judgement'],
      ] as const
    ).map(([id, label]) => ps(id, `Mental status — ${label.toLowerCase()}`, 'assessment', txt(300), 'R')),
    ...(
      [
        ['validityEffort', 'Effort'],
        ['validityCooperation', 'Cooperation'],
        ['validityFatigue', 'Freedom from fatigue'],
        ['validityAttention', 'Attention'],
        ['validityRapport', 'Rapport'],
      ] as const
    ).map(([id, label]) =>
      ps(id, `Test-session validity — ${label.toLowerCase()}`, 'assessment', { type: 'enum', values: QUALITY }, 'C', {
        condition: TESTED,
        helpText: 'Required on every encounter with a psychometric administration',
      }),
    ),
    ps('validityResponseStyle', 'Test-session validity — response style', 'assessment', txt(300), 'C', {
      condition: TESTED,
    }),
    ps('fba', 'Functional behavioural analysis', 'assessment', txt(1000), 'O'),
    ps('structuredInterview', 'Structured interview record', 'assessment', txt(2000), 'O'),
    // ── risk (every encounter) ──
    ps(
      'riskScreen',
      'Risk screen',
      'risk',
      { type: 'enum', values: ['NO_CURRENT_CONCERN', 'CONCERN_IDENTIFIED'] },
      'M',
    ),
    ps('riskDisclosures', 'Disclosed in this encounter', 'risk', { type: 'multi', values: RISK_DISCLOSURES }, 'C', {
      condition: eq('psych.riskScreen', 'CONCERN_IDENTIFIED'),
    }),
    ps('riskReview', 'Risk review', 'risk', txt(1000), 'M'),
    ps('riskIdeation', 'Ideation (nature, frequency)', 'risk', txt(1000), 'C', { condition: riskTriggered }),
    ps('riskPlanIntent', 'Plan and intent', 'risk', txt(1000), 'C', { condition: riskTriggered }),
    ps('riskMeans', 'Access to means', 'risk', txt(1000), 'C', { condition: riskTriggered }),
    ps('riskHistory', 'Previous attempts / self-harm history', 'risk', txt(1000), 'C', { condition: riskTriggered }),
    ps('riskProtective', 'Protective factors', 'risk', txt(1000), 'C', { condition: riskTriggered }),
    ps('riskDisposition', 'Disposition', 'risk', { type: 'enum', values: RISK_DISPOSITIONS }, 'C', {
      condition: riskTriggered,
      helpText: 'A safety plan created or reviewed in this encounter is also required to sign',
    }),
    // ── case formulation ──
    ps('formulationModel', 'Formulation model', 'formulation', { type: 'enum', values: FORMULATION_MODELS }, 'R'),
    ...(
      [
        ['cbtSituation', 'Situation'],
        ['cbtThoughts', 'Thoughts'],
        ['cbtEmotions', 'Emotions'],
        ['cbtBehaviours', 'Behaviours'],
        ['cbtPhysiology', 'Physical sensations'],
      ] as const
    ).map(([id, label]) =>
      ps(id, `CBT cross-sectional — ${label.toLowerCase()}`, 'formulation', txt(1000), 'O', {
        visibility: eq('psych.formulationModel', 'CBT_CROSS_SECTIONAL'),
      }),
    ),
    ...(
      [
        ['beckEarly', 'Early experiences'],
        ['beckCoreBeliefs', 'Core beliefs'],
        ['beckAssumptions', 'Conditional assumptions'],
        ['beckStrategies', 'Compensatory strategies'],
      ] as const
    ).map(([id, label]) =>
      ps(id, `Longitudinal — ${label.toLowerCase()}`, 'formulation', txt(1000), 'O', {
        visibility: eq('psych.formulationModel', 'BECKIAN_LONGITUDINAL'),
      }),
    ),
    ps('dbtVulnerability', 'Biosocial — emotional vulnerability', 'formulation', txt(1000), 'O', {
      visibility: eq('psych.formulationModel', 'DBT_BIOSOCIAL'),
    }),
    ps('dbtEnvironment', 'Biosocial — invalidating environment', 'formulation', txt(1000), 'O', {
      visibility: eq('psych.formulationModel', 'DBT_BIOSOCIAL'),
    }),
    ps('formulationNarrative', 'Formulation summary', 'formulation', txt(3000), 'R'),
    ps(
      'genogram',
      'Genogram',
      'formulation',
      {
        type: 'rows',
        maxRows: 40,
        columns: [
          { id: 'person', label: 'Person', value: { type: 'text', maxLength: 80 }, required: true },
          { id: 'relation', label: 'Relation to client', value: { type: 'text', maxLength: 80 }, required: true },
          { id: 'age', label: 'Age', value: { type: 'number', min: 0, max: 120, integer: true } },
          { id: 'living', label: 'Living', value: { type: 'boolean' } },
          { id: 'notes', label: 'Notes', value: { type: 'text', maxLength: 200 } },
        ],
      },
      'C',
      { condition: eq('psych.modality', 'SYSTEMIC_FAMILY'), helpText: 'Required for family / systemic work' },
    ),
    ps(
      'ecomap',
      'Ecomap',
      'formulation',
      {
        type: 'rows',
        maxRows: 20,
        columns: [
          { id: 'system', label: 'Person or system', value: { type: 'text', maxLength: 80 }, required: true },
          {
            id: 'connection',
            label: 'Connection',
            value: { type: 'enum', values: ['STRONG', 'MODERATE', 'WEAK', 'STRESSFUL'] },
            required: true,
          },
          { id: 'notes', label: 'Notes', value: { type: 'text', maxLength: 200 } },
        ],
      },
      'O',
    ),
    ps(
      'exposureHierarchy',
      'Exposure hierarchy',
      'formulation',
      {
        type: 'rows',
        maxRows: 20,
        unique: ['situation'],
        columns: [
          { id: 'situation', label: 'Situation', value: { type: 'text', maxLength: 200 }, required: true },
          {
            id: 'suds',
            label: 'SUDS (0–100)',
            value: { type: 'number', min: 0, max: 100, integer: true },
            required: true,
          },
        ],
      },
      'O',
    ),
    ps(
      'chainAnalysis',
      'Behaviour chain analysis',
      'formulation',
      {
        type: 'rows',
        maxRows: 20,
        columns: [
          {
            id: 'link',
            label: 'Link',
            value: {
              type: 'enum',
              values: ['VULNERABILITY', 'PROMPTING_EVENT', 'LINK', 'PROBLEM_BEHAVIOUR', 'CONSEQUENCE'],
            },
            required: true,
          },
          { id: 'description', label: 'What happened', value: { type: 'text', maxLength: 300 }, required: true },
        ],
      },
      'O',
    ),
    ps(
      'lifeEvents',
      'Life-event timeline',
      'formulation',
      {
        type: 'rows',
        maxRows: 30,
        columns: [
          { id: 'when', label: 'When (year or age)', value: { type: 'text', maxLength: 40 }, required: true },
          { id: 'event', label: 'Event', value: { type: 'text', maxLength: 200 }, required: true },
          { id: 'impact', label: 'Impact', value: { type: 'text', maxLength: 200 } },
        ],
      },
      'O',
    ),
    // ── session record ──
    ps('modality', 'Modality', 'session', { type: 'enum', values: MODALITIES }, 'C', { condition: SESSION }),
    ps('delivery', 'Delivery', 'session', { type: 'enum', values: DELIVERY }, 'C', { condition: SESSION }),
    ps('durationMin', 'Duration', 'session', { type: 'number', min: 5, max: 300, integer: true }, 'C', {
      unit: 'min',
      condition: SESSION,
    }),
    ps('presentingState', 'Presenting state', 'session', txt(1000), 'R'),
    ps('agenda', 'Agenda', 'session', txt(500), 'R'),
    ps('interventions', 'Interventions used', 'session', txt(1000), 'C', { condition: SESSION }),
    ps(
      'homeworkCompletion',
      'Homework from last session',
      'session',
      { type: 'enum', values: HOMEWORK_COMPLETION },
      'R',
    ),
    ps('homeworkSet', 'Homework set', 'session', txt(500), 'R', {
      helpText: 'The client sees this and can check it in',
    }),
    ps('observations', 'Clinical observations', 'session', txt(1000), 'R'),
    ps('response', 'Client response', 'session', txt(1000), 'R'),
    ps(
      'progressGas',
      'Progress (goal attainment, −2 to +2)',
      'session',
      { type: 'number', min: -2, max: 2, integer: true },
      'O',
      {
        unit: '{score}',
      },
    ),
    ps('nextSessionGoal', 'Goal for the next session', 'session', txt(300), 'R'),
    // ── impression and plan (common core) ──
    shared('core.impression', { label: 'Clinical impression' }),
    shared('core.diagnoses', { obligation: 'R' }),
    shared('core.plan'),
    shared('core.followUp', { obligation: 'R' }),
  ],
};
