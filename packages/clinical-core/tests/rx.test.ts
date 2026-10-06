import { describe, expect, it } from 'vitest';
import {
  checkOverrides,
  curatedHighSeverity,
  ingredientsOf,
  mentions,
  runGates,
  words,
  type RxFacts,
  type RxItem,
} from '../src/rx/gates.ts';
import { CLASSES, CURATED_PAIRS, CURATED_SOURCE } from '../src/rx/curated.ts';

const facts = (over: Partial<RxFacts> = {}): RxFacts => ({
  allergyStatus: 'NO_KNOWN_ALLERGIES',
  allergies: [],
  currentMeds: [],
  ageYears: 40,
  weightKg: 60,
  egfr: null,
  pregnant: null,
  lactating: null,
  ...over,
});
const item = (position: number, drugText: string, over: Partial<RxItem> = {}): RxItem => ({
  position,
  drugText,
  ...over,
});
const rules = (items: RxItem[], f: RxFacts = facts()) =>
  runGates(items, f).findings.map((x) => [x.rule, x.severity, x.positions]);
const safetyRules = (items: RxItem[], f: RxFacts = facts()) =>
  runGates(items, f).findings.filter((x) => x.rule !== 'dose.reference-unavailable');

describe('name matching', () => {
  it('matches whole words, case- and punctuation-insensitively', () => {
    expect(words('Tab. WARFARIN-5mg')).toEqual(['tab', 'warfarin', '5mg']);
    expect(mentions('Tab Warfarin 5 mg', 'warfarin')).toBe(true);
    expect(mentions('Mefenamic Acid 500', 'mefenamic acid')).toBe(true);
    expect(mentions('Codeine', 'code')).toBe(false);
    expect(mentions('anything', '')).toBe(false);
    expect(ingredientsOf('Ibuprofen 400 + Paracetamol')).toEqual(['ibuprofen']);
    expect(ingredientsOf('Tab Warfarin 5 mg')).toEqual(['warfarin']);
    expect(ingredientsOf('Vitamin D3')).toEqual([]);
  });
});

describe('gate 1 — allergy', () => {
  it('allergies not assessed block prescribing', () => {
    expect(rules([item(1, 'Amoxicillin 500 mg')], facts({ allergyStatus: 'NOT_YET_ASSESSED' }))).toContainEqual([
      'allergy.not-assessed',
      'blocked',
      [1],
    ]);
  });
  it('a matching substance is a hard stop (verified or patient-reported)', () => {
    const f = facts({
      allergyStatus: 'KNOWN_ALLERGIES',
      allergies: [
        { id: 'a1', substanceText: 'Amoxicillin', source: 'VERIFIED' },
        { id: 'a2', substanceText: 'sulfa drugs', source: 'PATIENT_REPORTED' },
      ],
    });
    const out = safetyRules([item(1, 'Cap Amoxicillin 500 mg'), item(2, 'Paracetamol 650')], f);
    expect(out).toEqual([
      {
        id: 'ALLERGY|a1|1',
        gate: 'ALLERGY',
        rule: 'allergy.substance',
        severity: 'hard_stop',
        message: 'Cap Amoxicillin 500 mg matches the recorded allergy to Amoxicillin',
        positions: [1],
      },
    ]);
    const reported = safetyRules([item(1, 'Sulfamethoxazole sulfa')], f);
    expect(reported[0]?.message).toBe(
      'Sulfamethoxazole sulfa matches the recorded allergy to sulfa drugs (patient-reported)',
    );
  });
  it('an allergy to a class catches its members', () => {
    const f = facts({
      allergyStatus: 'KNOWN_ALLERGIES',
      allergies: [{ id: 'n', substanceText: 'NSAIDs (wheeze)', source: 'VERIFIED' }],
    });
    expect(safetyRules([item(1, 'Diclofenac 50 mg')], f)).toEqual([
      expect.objectContaining({
        rule: 'allergy.class.nsaid',
        severity: 'hard_stop',
        message: 'Diclofenac 50 mg is in NSAIDs; allergy recorded to NSAIDs (wheeze)',
      }),
    ]);
  });
});

describe('gate 2 — interaction (curated audit pairs only)', () => {
  it('flags every audit-named pair as major, in either order', () => {
    const cases: Array<[string, string, string]> = [
      ['Warfarin 5 mg', 'Fluconazole 150 mg', 'interaction.warfarin+fluconazole'],
      ['Amiodarone 200', 'Warfarin 2 mg', 'interaction.warfarin+amiodarone'],
      ['Warfarin', 'Azithromycin 500', 'interaction.warfarin+azithromycin'],
      ['Warfarin', 'Aspirin 75', 'interaction.warfarin+aspirin'],
      ['Warfarin', 'Naproxen 250', 'interaction.warfarin+nsaid'],
      ['Phenelzine 15', 'Tramadol 50', 'interaction.maoi+serotonergic'],
      ['Sertraline 50', 'Sumatriptan 50', 'interaction.ssri+triptan'],
      ['Ramipril 5', 'Telmisartan 40', 'interaction.acei+arb'],
      ['Atorvastatin 20', 'Gemfibrozil 600', 'interaction.statin+gemfibrozil'],
      ['Methotrexate 7.5', 'Ibuprofen 400', 'interaction.methotrexate+nsaid'],
      ['Tramadol 50', 'Clonazepam 0.5', 'interaction.opioid+benzodiazepine'],
    ];
    for (const [a, b, rule] of cases) {
      const found = runGates([item(1, a), item(2, b)], facts()).findings.filter((f) => f.gate === 'INTERACTION');
      expect(
        found.map((f) => f.rule),
        `${a} + ${b}`,
      ).toContain(rule);
      expect(found.every((f) => f.severity === 'major')).toBe(true);
    }
  });
  it('checks new items against current medicines but never current against current', () => {
    const f = facts({
      currentMeds: [
        { drugText: 'Warfarin 5 mg', source: 'PLATFORM' },
        { drugText: 'Aspirin 75', source: 'EXTERNAL' },
      ],
    });
    expect(runGates([item(1, 'Paracetamol')], f).findings.filter((x) => x.gate === 'INTERACTION')).toEqual([]);
    const withNsaid = runGates([item(1, 'Ibuprofen 400')], f).findings.filter((x) => x.gate === 'INTERACTION');
    expect(withNsaid).toEqual([
      {
        id: 'INTERACTION|warfarin+nsaid|1|warfarin-5-mg',
        gate: 'INTERACTION',
        rule: 'interaction.warfarin+nsaid',
        severity: 'major',
        message: 'Warfarin with an NSAID: bleeding risk (Warfarin 5 mg + Ibuprofen 400, current medicine)',
        positions: [1],
      },
    ]);
    const reported = facts({ currentMeds: [{ drugText: 'Warfarin', source: 'PATIENT_REPORTED' }] });
    expect(runGates([item(1, 'Aspirin')], reported).findings.find((x) => x.gate === 'INTERACTION')?.message).toContain(
      'patient-reported medicine',
    );
  });
  it('the provider is replaceable; coverage is always reported as limited', () => {
    const none = { name: 'none', check: () => [] };
    expect(
      runGates([item(1, 'Warfarin'), item(2, 'Aspirin')], facts(), none).findings.some((f) => f.gate === 'INTERACTION'),
    ).toBe(false);
    expect(runGates([], facts()).interactionCoverage).toBe('LIMITED');
    expect(curatedHighSeverity.name).toBe('CuratedHighSeverityProvider');
  });
  it('seed data is only the audit-named pairs and awaits clinical review', () => {
    expect(CURATED_PAIRS.map((p) => p.id)).toEqual([
      'warfarin+fluconazole',
      'warfarin+amiodarone',
      'warfarin+azithromycin',
      'warfarin+aspirin',
      'warfarin+nsaid',
      'maoi+serotonergic',
      'ssri+triptan',
      'acei+arb',
      'statin+gemfibrozil',
      'methotrexate+nsaid',
      'opioid+benzodiazepine',
    ]);
    expect(CURATED_SOURCE).toMatchObject({ reviewedBy: null, pendingClinicalReview: true });
    for (const c of Object.values(CLASSES)) expect(c.atc.length, c.id).toBeGreaterThan(0);
  });
});

describe('gate 3 — duplicate therapy', () => {
  it('same ingredient, same class, and against current medicines', () => {
    expect(rules([item(1, 'Ibuprofen 400'), item(2, 'Ibuprofen 200 + Paracetamol')]).slice(0, 2)).toEqual([
      ['duplicate.ingredient', 'major', [1, 2]],
      ['dose.reference-unavailable', 'minor', []],
    ]);
    expect(safetyRules([item(1, 'Atorvastatin 10'), item(2, 'Rosuvastatin 5')]).map((f) => f.rule)).toEqual([
      'duplicate.class.statin',
    ]);
    expect(safetyRules([item(1, 'Vitamin D3'), item(2, 'vitamin d3')]).map((f) => f.rule)).toEqual([
      'duplicate.ingredient',
    ]);
    // Two different serotonergic drugs are an interaction question, not a duplicate.
    expect(safetyRules([item(1, 'Tramadol'), item(2, 'Duloxetine')]).filter((f) => f.gate === 'DUPLICATE')).toEqual([]);
    const current = facts({
      currentMeds: [
        { drugText: 'Metformin 500', source: 'EXTERNAL' },
        { drugText: 'Pantoprazole', source: 'PATIENT_REPORTED' },
      ],
    });
    expect(
      safetyRules([item(1, 'metformin 500'), item(2, 'Pantoprazole 40')], current).map((f) => [f.rule, f.severity]),
    ).toEqual([['duplicate.current', 'major']]);
    expect(safetyRules([item(1, 'Pantoprazole')], current).map((f) => [f.rule, f.severity])).toEqual([
      ['duplicate.patient-reported', 'moderate'],
    ]);
  });
});

describe('gate 4 — dose and organ', () => {
  it('per-kg doses need a current weight; impossible frequencies are blocked; low eGFR is flagged', () => {
    expect(rules([item(1, 'Paracetamol syrup', { dose: 15, doseUnit: 'mg/kg' })], facts({ weightKg: null }))).toEqual([
      ['dose.weight-required', 'blocked', [1]],
      ['dose.reference-unavailable', 'minor', []],
    ]);
    expect(safetyRules([item(1, 'Paracetamol syrup', { dose: 15, doseUnit: 'mg/kg' })])).toEqual([]);
    expect(safetyRules([item(1, 'X', { timesPerDay: 4, intervalHours: 8 })]).map((f) => f.rule)).toEqual([
      'dose.frequency-inconsistent',
    ]);
    expect(safetyRules([item(1, 'X', { timesPerDay: 3, intervalHours: 8 })])).toEqual([]);
    expect(safetyRules([item(1, 'X')], facts({ egfr: 24.6 }))).toEqual([
      expect.objectContaining({
        rule: 'dose.renal-egfr-below-30',
        severity: 'moderate',
        message: 'eGFR 25 mL/min/1.73m² — review renally cleared medicines and doses',
      }),
    ]);
    expect(safetyRules([item(1, 'X')], facts({ egfr: 45 }))).toEqual([]);
  });
});

describe('gate 5 — population', () => {
  it('pregnancy, lactation and age 65+ flags; nothing for an empty prescription', () => {
    expect(
      safetyRules([item(1, 'X')], facts({ pregnant: true, lactating: true, ageYears: 70 })).map((f) => [
        f.rule,
        f.severity,
      ]),
    ).toEqual([
      ['population.pregnancy', 'moderate'],
      ['population.lactation', 'moderate'],
      ['population.age-65', 'minor'],
    ]);
    expect(runGates([], facts({ pregnant: true, ageYears: 80 })).findings).toEqual([]);
    expect(safetyRules([item(1, 'X')], facts({ ageYears: null }))).toEqual([]);
  });
});

describe('overrides', () => {
  it('blocked findings cannot be overridden; hard stops and majors need a reason; hard stops need step-up', () => {
    const f = facts({
      allergyStatus: 'KNOWN_ALLERGIES',
      allergies: [{ id: 'a', substanceText: 'aspirin', source: 'VERIFIED' }],
    });
    const { findings } = runGates([item(1, 'Aspirin 75'), item(2, 'Warfarin 5')], f);
    const ids = findings.map((x) => x.id);
    expect(ids).toEqual(['ALLERGY|a|1', 'INTERACTION|warfarin+aspirin|1,2|', 'DOSE|reference']);
    expect(checkOverrides(findings, {})).toEqual({ blocked: [], missing: findings.slice(0, 2), stepUp: true });
    expect(
      checkOverrides(findings, {
        'ALLERGY|a|1': 'too short',
        'INTERACTION|warfarin+aspirin|1,2|': 'Cardiology advised dual therapy',
      }).missing,
    ).toEqual([findings[0]]);
    expect(
      checkOverrides(findings, {
        'ALLERGY|a|1': 'Tolerated low dose under supervision',
        'INTERACTION|warfarin+aspirin|1,2|': 'Cardiology advised dual therapy',
      }).missing,
    ).toEqual([]);
    const blocked = runGates([item(1, 'X', { doseUnit: 'mg/kg' })], facts({ weightKg: null })).findings;
    expect(checkOverrides(blocked, {})).toMatchObject({ blocked: [blocked[0]], missing: [], stepUp: false });
  });
});
