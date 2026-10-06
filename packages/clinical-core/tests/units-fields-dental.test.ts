import { describe, expect, it } from 'vitest';
import { convert, toCanonical } from '../src/units/index.ts';
import {
  all,
  any,
  eq,
  evaluate,
  exists,
  field,
  isIn,
  present,
  val,
  type Rule,
  type RuleContext,
} from '../src/fields/rules.ts';
import { definitionProblems, evaluateObligations } from '../src/fields/obligations.ts';
import type { FieldDefinition, FormDefinition } from '../src/fields/types.ts';
import {
  describe as describeTooth,
  FDI_TEETH,
  fromPalmer,
  fromUniversal,
  isFdi,
  parse,
  render,
  toPalmer,
  toUniversal,
} from '../src/dental/notation.ts';

describe('units', () => {
  it('converts within a dimension using unit definitions and molar masses', () => {
    expect(convert(100, 'mg/dL{glucose}', 'mmol/L')).toEqual({ ok: true, value: expect.closeTo(5.5507, 4) });
    expect(convert(1, 'mg/dL{creatinine}', 'umol/L')).toEqual({ ok: true, value: expect.closeTo(88.42, 6) });
    expect(convert(98.6, '[degF]', 'Cel')).toEqual({ ok: true, value: expect.closeTo(37, 9) });
    expect(convert(37, 'Cel', '[degF]')).toEqual({ ok: true, value: expect.closeTo(98.6, 9) });
    expect(convert(13.3, 'kPa', 'mm[Hg]')).toEqual({ ok: true, value: expect.closeTo(99.758, 3) });
    expect(convert(154, '[lb_av]', 'kg')).toEqual({ ok: true, value: expect.closeTo(69.853, 3) });
    expect(convert(70, '[in_i]', 'cm')).toEqual({ ok: true, value: expect.closeTo(177.8, 9) });
  });
  it('refuses unknown units, cross-dimension conversion and missing values', () => {
    expect(convert(1, 'kg', 'furlong')).toEqual({ ok: false, reason: 'unknown unit furlong' });
    expect(convert(1, 'stone', 'kg')).toEqual({ ok: false, reason: 'unknown unit stone' });
    expect(convert(1, 'kg', 'cm')).toEqual({ ok: false, reason: 'cannot convert kg to cm' });
    expect(convert(Number.NaN, 'kg', 'g')).toEqual({ ok: false, reason: 'value is missing' });
  });
  it('stores canonical units', () => {
    expect(toCanonical(1800, 'g')).toEqual({ ok: true, value: { value: 1.8, unit: 'kg' } });
    expect(toCanonical(1, 'm')).toEqual({ ok: true, value: { value: 100, unit: 'cm' } });
    expect(toCanonical(1, 'parsec')).toEqual({ ok: false, reason: 'unknown unit parsec' });
    expect(toCanonical(Number.NaN, 'g')).toEqual({ ok: false, reason: 'value is missing' });
  });
});

const ctx = (fields: Record<string, unknown>, extra: Partial<RuleContext> = {}): RuleContext => ({
  fields,
  actor: {},
  patient: {},
  ...extra,
});

describe('rules', () => {
  it('evaluates every operator; missing values never satisfy a threshold', () => {
    const c = ctx(
      { n: 5, s: 'x', list: ['a', 'b'], empty: [], blank: '  ' },
      { actor: { role: 'doctor' }, patient: { ageYears: 70 } },
    );
    expect(evaluate({ op: 'gt', left: field('n'), right: val(4) }, c)).toBe(true);
    expect(evaluate({ op: 'gte', left: field('n'), right: val(5) }, c)).toBe(true);
    expect(evaluate({ op: 'lt', left: field('n'), right: val(5) }, c)).toBe(false);
    expect(evaluate({ op: 'lte', left: field('n'), right: val(5) }, c)).toBe(true);
    expect(evaluate({ op: 'gt', left: field('missing'), right: val(0) }, c)).toBe(false);
    expect(evaluate({ op: 'neq', left: field('s'), right: val('y') }, c)).toBe(true);
    expect(evaluate(eq('s', 'x'), c)).toBe(true);
    expect(evaluate(isIn('list', ['b']), c)).toBe(true);
    expect(evaluate(isIn('s', ['x', 'z']), c)).toBe(true);
    expect(evaluate(isIn('s', ['z']), c)).toBe(false);
    expect(evaluate(exists('empty'), c)).toBe(false);
    expect(evaluate(exists('blank'), c)).toBe(false);
    expect(evaluate({ op: 'not', rule: exists('n') }, c)).toBe(false);
    expect(evaluate(all(exists('n'), exists('s')), c)).toBe(true);
    expect(evaluate(any(exists('missing'), exists('s')), c)).toBe(true);
    expect(evaluate({ op: 'eq', left: { actor: 'role' }, right: val('doctor') }, c)).toBe(true);
    expect(evaluate({ op: 'gte', left: { patient: 'ageYears' }, right: val(65) }, c)).toBe(true);
    expect(present(0)).toBe(true);
    expect(present(false)).toBe(true);
    expect(present(null)).toBe(false);
  });
});

// The obligation examples brief §7.0.3 asks to implement as tests.
const PAIRED = ['eye', 'ear', 'upper_limb', 'lower_limb', 'breast'];
const def = (id: string, obligation: FieldDefinition['obligation'], condition?: Rule): FieldDefinition => ({
  id,
  label: id,
  workspace: 'CORE',
  section: 's',
  control: 'free-text',
  value: { type: 'text', maxLength: 100 },
  obligation,
  ...(condition && { condition }),
  provenance: 'P6_AUTHORED',
  storage: { kind: 'json', table: 't', path: id, schemaVersion: 1 },
  editable: true,
});
const FORM: FormDefinition = {
  id: 'test',
  version: 1,
  workspace: 'CORE',
  fields: [
    def('complaint', 'M'),
    def('procedure', 'O'),
    def('procedure.consentRef', 'C', exists('procedure')),
    def('rx.weightBasedDrug', 'O'),
    def('weight.recent', 'C', any(eq('rx.weightBasedDrug', true), exists('la.agent'))),
    def('site', 'O'),
    def('laterality', 'C', isIn('site', PAIRED)),
    def('procedure.cosmetic', 'O'),
    def('procedure.mediaConsentRef', 'C', all(exists('procedure'), eq('procedure.cosmetic', true))),
    def('la.agent', 'O'),
    def('notes', 'R'),
    { ...def('pregnancy', 'O'), visibility: { op: 'eq', left: { patient: 'sex' }, right: val('female') } },
  ],
};

describe('obligation evaluator (§7.0.3 examples)', () => {
  it('only mandatory fields block an empty encounter; recommended are flagged', () => {
    expect(evaluateObligations(FORM, ctx({}))).toEqual({
      missing: ['complaint'],
      recommended: ['notes'],
      hidden: ['pregnancy'],
    });
  });
  it('procedure selected ⇒ consent reference required', () => {
    expect(evaluateObligations(FORM, ctx({ complaint: 'x', procedure: 'biopsy' })).missing).toEqual([
      'procedure.consentRef',
    ]);
  });
  it('weight-based drug or local anaesthetic ⇒ recent weight required', () => {
    expect(evaluateObligations(FORM, ctx({ complaint: 'x', 'rx.weightBasedDrug': true })).missing).toEqual([
      'weight.recent',
    ]);
    expect(evaluateObligations(FORM, ctx({ complaint: 'x', 'la.agent': 'articaine_4_adrenaline' })).missing).toEqual([
      'weight.recent',
    ]);
    expect(
      evaluateObligations(FORM, ctx({ complaint: 'x', 'la.agent': 'articaine_4_adrenaline', 'weight.recent': 62 }))
        .missing,
    ).toEqual([]);
  });
  it('paired anatomical structure ⇒ laterality required', () => {
    expect(evaluateObligations(FORM, ctx({ complaint: 'x', site: 'eye' })).missing).toEqual(['laterality']);
    expect(evaluateObligations(FORM, ctx({ complaint: 'x', site: 'nose' })).missing).toEqual([]);
  });
  it('cosmetic procedure ⇒ procedure consent and media consent required', () => {
    expect(
      evaluateObligations(FORM, ctx({ complaint: 'x', procedure: 'filler', 'procedure.cosmetic': true })).missing,
    ).toEqual(['procedure.consentRef', 'procedure.mediaConsentRef']);
  });
  it('visibility rules hide fields from evaluation', () => {
    expect(evaluateObligations(FORM, ctx({ complaint: 'x' }, { patient: { sex: 'female' } })).hidden).toEqual([]);
  });
  it('rejects malformed definitions', () => {
    const bad: FormDefinition = {
      id: 'bad',
      version: 1,
      workspace: 'CORE',
      fields: [
        def('a', 'C'),
        def('a', 'O'),
        { ...def('bmi', 'O'), provenance: 'P2_COMPUTED', editable: true },
        { ...def('allergy', 'O'), provenance: 'P1_INHERITED' },
      ],
    };
    expect(definitionProblems(bad)).toEqual([
      'a: conditional field without a condition',
      'a: duplicate field id',
      'bmi: P2_COMPUTED needs a provenance source',
      'bmi: computed fields name their calculator and are never editable',
      'allergy: P1_INHERITED needs a provenance source',
    ]);
    expect(definitionProblems(FORM)).toEqual([]);
  });
});

describe('dental notation (all 52 teeth)', () => {
  it('has 32 permanent and 20 primary FDI ids', () => {
    expect(FDI_TEETH).toHaveLength(52);
    expect(FDI_TEETH.filter((t) => t < 50)).toHaveLength(32);
    expect(isFdi(19)).toBe(false);
    expect(isFdi(56)).toBe(false);
  });
  it('round-trips every tooth through FDI, Universal and Palmer', () => {
    for (const t of FDI_TEETH) {
      for (const n of ['FDI', 'Universal', 'Palmer'] as const) {
        const code = render(t, n);
        expect(code, `${t} ${n}`).not.toBeNull();
        expect(parse(code as string, n), `${t} ${n} ${code}`).toBe(t);
      }
    }
  });
  it('matches the standard anchors', () => {
    expect(toUniversal(18)).toBe('1');
    expect(toUniversal(28)).toBe('16');
    expect(toUniversal(38)).toBe('17');
    expect(toUniversal(48)).toBe('32');
    expect(toUniversal(55)).toBe('A');
    expect(toUniversal(65)).toBe('J');
    expect(toUniversal(75)).toBe('K');
    expect(toUniversal(85)).toBe('T');
    expect(toPalmer(16)).toBe('6┘');
    expect(toPalmer(26)).toBe('└6');
    expect(toPalmer(36)).toBe('┌6');
    expect(toPalmer(46)).toBe('6┐');
    expect(toPalmer(54)).toBe('D┘');
    expect(describeTooth(46)).toEqual({ quadrant: 'LR', position: 6, dentition: 'permanent' });
  });
  it('rejects codes that are not teeth', () => {
    expect(render(19, 'FDI')).toBeNull();
    expect(toUniversal(19)).toBeNull();
    expect(toPalmer(19)).toBeNull();
    expect(describeTooth(9)).toBeNull();
    expect(parse('19', 'FDI')).toBeNull();
    expect(fromUniversal('33')).toBeNull();
    expect(fromUniversal('U')).toBeNull();
    expect(fromUniversal('1a')).toBeNull();
    expect(fromPalmer('9┘')).toBeNull();
    expect(fromPalmer('6')).toBeNull();
    expect(fromPalmer('a┐')).toBe(81);
  });
});
