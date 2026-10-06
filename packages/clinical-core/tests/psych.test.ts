import { describe, expect, it } from 'vitest';
import { definitionProblems, evaluateObligations } from '../src/fields/obligations.ts';
import { currentForm } from '../src/forms/registry.ts';
import { PSYCH_ENCOUNTER } from '../src/forms/psychology.ts';
import { INSTRUMENT_SEED, renderable } from '../src/instruments/registry.ts';
import { bandLabel, scoreInstrument, SCORERS } from '../src/instruments/scoring.ts';
import { rci } from '../src/calc/psychology.ts';
import {
  CRISIS_LINES,
  diffSafetyPlans,
  diffTreatmentPlans,
  riskTriggers,
  safetyPlanProblems,
  treatmentPlanProblems,
  type SafetyPlanContent,
  type TreatmentPlanContent,
} from '../src/psych/model.ts';
import { workspaceForSpecialty } from '../src/workspace/map.ts';

const items = (n: number, v: number) => Array.from({ length: n }, () => v);

describe('instrument registry (§7.0.13, §8.3)', () => {
  it('seeds every §8.3 instrument once; licensed and permission-required ones are disabled', () => {
    expect(new Set(INSTRUMENT_SEED.map((i) => i.id)).size).toBe(INSTRUMENT_SEED.length);
    for (const id of ['phq9', 'gad7', 'dass21', 'k10', 'pcl5', 'audit', 'epds'])
      expect(INSTRUMENT_SEED.find((i) => i.id === id)).toMatchObject({ licenceStatus: 'FREE', enabled: true });
    for (const id of ['bdi2', 'mmse', 'moca', 'wechsler_intelligence', 'mmpi', 'scoff', 'ors_srs', 'ybocs'])
      expect(INSTRUMENT_SEED.find((i) => i.id === id)?.enabled).toBe(false);
  });
  it('renders only enabled FREE instruments or ones with a customer licence on record', () => {
    expect(renderable({ enabled: true, licenceStatus: 'FREE', customerLicenceRef: null })).toBe(true);
    expect(renderable({ enabled: false, licenceStatus: 'FREE', customerLicenceRef: null })).toBe(false);
    expect(renderable({ enabled: true, licenceStatus: 'LICENSED', customerLicenceRef: null })).toBe(false);
    expect(renderable({ enabled: true, licenceStatus: 'LICENSED', customerLicenceRef: '  ' })).toBe(false);
    expect(renderable({ enabled: true, licenceStatus: 'LICENSED', customerLicenceRef: 'LIC-2026-001' })).toBe(true);
    expect(renderable({ enabled: false, licenceStatus: 'LICENSED', customerLicenceRef: 'LIC-2026-001' })).toBe(false);
  });
});

describe('scoring administrations (§8.2 golden values)', () => {
  it('PHQ-9: total, band, and item 9 escalates risk', () => {
    expect(scoreInstrument('phq9', { mode: 'ITEMS', items: [2, 2, 2, 2, 2, 0, 0, 0, 0] })).toEqual({
      ok: true,
      value: { raw: 10, derived: {}, band: 'moderate', riskEscalation: false },
    });
    expect(scoreInstrument('phq9', { mode: 'ITEMS', items: [0, 0, 0, 0, 0, 0, 0, 0, 1] })).toMatchObject({
      ok: true,
      value: { raw: 1, band: 'minimal', riskEscalation: true },
    });
    expect(scoreInstrument('phq9', { mode: 'ITEMS', items: [0, 0, 0] })).toEqual({
      ok: false,
      reason: 'exactly 9 item scores are required',
    });
    expect(scoreInstrument('phq9', { mode: 'SUBSCALES', subscales: {} })).toEqual({
      ok: false,
      reason: 'enter a response for every item',
    });
    expect(SCORERS.phq9?.riskItem).toBe(9);
  });
  it('GAD-7, K10, PCL-5, AUDIT, EPDS bands', () => {
    expect(scoreInstrument('gad7', { mode: 'ITEMS', items: items(7, 3) })).toMatchObject({
      value: { raw: 21, band: 'severe' },
    });
    expect(scoreInstrument('k10', { mode: 'ITEMS', items: items(10, 3) })).toMatchObject({
      value: { raw: 30, band: 'very_high' },
    });
    expect(scoreInstrument('pcl5', { mode: 'ITEMS', items: [...items(16, 2), 1, 0, 0, 0] })).toMatchObject({
      value: { raw: 33, band: 'provisional_positive' },
    });
    expect(scoreInstrument('audit', { mode: 'ITEMS', items: [4, 4, 4, 0, 0, 0, 0, 0, 2, 2] })).toMatchObject({
      value: { raw: 16, band: 'harmful' },
    });
    expect(scoreInstrument('epds', { mode: 'ITEMS', items: [2, 2, 2, 2, 2, 2, 1, 0, 0, 1] })).toMatchObject({
      value: { raw: 14, band: 'probable_depression', riskEscalation: true },
    });
  });
  it('DASS-21 from subscale sums: × 2 with a band per subscale', () => {
    expect(
      scoreInstrument('dass21', { mode: 'SUBSCALES', subscales: { depression: 7, anxiety: 5, stress: 10 } }),
    ).toEqual({
      ok: true,
      value: {
        raw: 22,
        derived: { depression: 14, anxiety: 10, stress: 20 },
        band: null,
        subscaleBands: { depression: 'moderate', anxiety: 'moderate', stress: 'moderate' },
        riskEscalation: false,
      },
    });
    expect(
      scoreInstrument('dass21', { mode: 'SUBSCALES', subscales: { depression: 22, anxiety: 0, stress: 0 } }),
    ).toMatchObject({ ok: false });
    expect(
      scoreInstrument('dass21', { mode: 'SUBSCALES', subscales: { depression: 1, anxiety: 1, stress: 1, other: 1 } }),
    ).toEqual({
      ok: false,
      reason: 'unknown subscale other',
    });
    expect(scoreInstrument('dass21', { mode: 'ITEMS', items: [] })).toEqual({
      ok: false,
      reason: 'enter the subscale sums',
    });
  });
  it('screeners without bands give totals only; unknown instruments are external results', () => {
    expect(scoreInstrument('phq2', { mode: 'ITEMS', items: [2, 1] })).toEqual({
      ok: true,
      value: { raw: 3, derived: {}, band: null, riskEscalation: false },
    });
    expect(scoreInstrument('auditc', { mode: 'ITEMS', items: [5, 0, 0] })).toMatchObject({ ok: false });
    expect(scoreInstrument('bdi2', { mode: 'ITEMS', items: [] })).toMatchObject({
      ok: false,
      reason: expect.stringContaining('external result'),
    });
    expect(bandLabel('moderately_severe')).toBe('Moderately severe');
    expect(bandLabel(null)).toBe('No interpretation configured');
  });
  it('RCI: (X₂ − X₁) ÷ √(2·SEM²), SEM = SD·√(1 − r); |RCI| > 1.96 reliable', () => {
    // SD 5, r 0.84 → SEM 2; √(2·4) = 2.828; (8 − 18)/2.828 = −3.536.
    const r = rci({ before: 18, after: 8, sd: 5, reliability: 0.84 });
    expect(r.ok && r.value.rci).toBeCloseTo(-3.5355, 4);
    expect(r.ok && r.value.reliable).toBe(true);
    expect(rci({ before: 18, after: 16, sd: 5, reliability: 0.84 })).toMatchObject({
      ok: true,
      value: { reliable: false },
    });
  });
});

describe('PSYCHOLOGY form and risk workflow (§7.4)', () => {
  const ctx = (type: string, fields: Record<string, unknown> = {}) => ({
    fields: { ...fields, 'encounter.type': type },
    actor: {},
    patient: { ageYears: 30 },
  });
  it('is a valid definition, current for the workspace, routed from the specialty, with no process-note field', () => {
    expect(definitionProblems(PSYCH_ENCOUNTER)).toEqual([]);
    expect(currentForm('PSYCHOLOGY')).toBe(PSYCH_ENCOUNTER);
    expect(workspaceForSpecialty('Clinical Psychology')).toBe('PSYCHOLOGY');
    expect(workspaceForSpecialty('Psychiatry')).toBe('GENERAL');
    expect(PSYCH_ENCOUNTER.fields.some((f) => /process/i.test(f.id) || /process note/i.test(f.label))).toBe(false);
  });
  it('intake requires referral question, operationalised problem, goals, consent; every encounter a risk screen and review', () => {
    const intake = evaluateObligations(PSYCH_ENCOUNTER, ctx('NEW')).missing;
    expect(intake).toEqual(
      expect.arrayContaining([
        'psych.referralQuestion',
        'psych.problemFrequency',
        'psych.functionalImpact',
        'psych.clientGoals',
        'psych.consentAssessment',
        'psych.riskScreen',
        'psych.riskReview',
      ]),
    );
    const session = evaluateObligations(PSYCH_ENCOUNTER, ctx('FOLLOW_UP')).missing;
    expect(session).toEqual(
      expect.arrayContaining(['psych.riskReview', 'psych.modality', 'psych.delivery', 'psych.interventions']),
    );
    expect(session).not.toContain('psych.referralQuestion');
    expect(session).not.toContain('psych.riskDisposition');
  });
  it('an instrument risk item or a disclosure makes the risk assessment and disposition required', () => {
    const viaItem = evaluateObligations(PSYCH_ENCOUNTER, ctx('FOLLOW_UP', { 'psych.riskTriggered': true })).missing;
    expect(viaItem).toEqual(expect.arrayContaining(['psych.riskIdeation', 'psych.riskMeans', 'psych.riskDisposition']));
    const viaDisclosure = evaluateObligations(
      PSYCH_ENCOUNTER,
      ctx('FOLLOW_UP', { 'psych.riskScreen': 'CONCERN_IDENTIFIED', 'psych.riskDisclosures': ['SELF_HARM'] }),
    ).missing;
    expect(viaDisclosure).toContain('psych.riskDisposition');
    expect(
      riskTriggers({ 'psych.riskDisclosures': ['SELF_HARM'] }, [{ instrumentId: 'phq9', riskEscalation: true }]),
    ).toEqual([
      { source: 'PHQ9_ITEM9', detail: 'PHQ-9 item 9 answered above 0' },
      { source: 'DISCLOSURE', detail: 'Disclosed: self harm' },
    ]);
    expect(riskTriggers({}, [{ instrumentId: 'epds', riskEscalation: true }])[0]?.source).toBe('EPDS_ITEM10');
    expect(riskTriggers({}, [{ instrumentId: 'gad7', riskEscalation: false }])).toEqual([]);
  });
  it('test-session validity observations are required whenever an instrument was administered', () => {
    const tested = evaluateObligations(PSYCH_ENCOUNTER, ctx('NEW', { 'psych.instrumentsAdministered': true })).missing;
    expect(tested).toEqual(
      expect.arrayContaining(['psych.validityEffort', 'psych.validityRapport', 'psych.validityResponseStyle']),
    );
    expect(evaluateObligations(PSYCH_ENCOUNTER, ctx('NEW')).missing).not.toContain('psych.validityEffort');
  });
});

describe('treatment plan and safety plan', () => {
  const plan: TreatmentPlanContent = {
    modality: 'CBT',
    problems: ['Low mood with withdrawal from activities'],
    goals: ['Return to two social activities a week within 8 weeks'],
    sessionFrequency: 'Weekly',
    sessionCount: 12,
    interventions: 'Behavioural activation, cognitive restructuring',
    referrals: [{ to: 'PSYCHIATRY', reason: 'Medication review' }],
  };
  const safety: SafetyPlanContent = {
    warningSigns: ['Staying in bed all day'],
    copingStrategies: ['Walk in the park'],
    distractions: ['Tea shop with a friend'],
    supportContacts: [{ name: 'Sister', phone: '+91 98765 43210' }],
    professionals: [],
    meansSafety: ['Medicines kept by my sister'],
  };
  it('validates and diffs the treatment plan', () => {
    expect(treatmentPlanProblems(plan)).toEqual([]);
    expect(treatmentPlanProblems({ ...plan, problems: [], interventions: '' })).toEqual([
      'Add at least one problem',
      'Describe the interventions',
    ]);
    expect(treatmentPlanProblems({ ...plan, referrals: [{ to: 'X' as never, reason: '' }] })).toEqual([
      'Referral 1: choose where to and give the reason',
    ]);
    expect(
      diffTreatmentPlans(plan, { ...plan, sessionCount: 16, reviewDate: '2026-12-01' }).map((c) => [c.path, c.kind]),
    ).toEqual([
      ['sessionCount', 'changed'],
      ['reviewDate', 'added'],
    ]);
  });
  it('safety plan needs warning signs, coping and someone to contact; phones are checked; the crisis line is fixed', () => {
    expect(safetyPlanProblems(safety)).toEqual([]);
    expect(safetyPlanProblems({ ...safety, warningSigns: [], supportContacts: [] })).toEqual([
      'Add at least one warning sign',
      'Add at least one person or professional to contact',
    ]);
    expect(safetyPlanProblems({ ...safety, supportContacts: [{ name: 'Sister', phone: 'call me' }] })).toEqual([
      'People I can ask for help 1: phone number is not valid',
    ]);
    expect(diffSafetyPlans(safety, { ...safety, professionals: [{ name: 'Clinic', phone: '0731 400 0000' }] })).toEqual(
      [{ path: 'professionals', kind: 'added', before: [], after: [{ name: 'Clinic', phone: '0731 400 0000' }] }],
    );
    expect(CRISIS_LINES).toEqual([{ name: 'Tele-MANAS', number: '14416' }]);
  });
});
