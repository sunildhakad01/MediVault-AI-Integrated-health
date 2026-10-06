import { describe, expect, it } from 'vitest';
import { checkDraft, valueProblem } from '../src/fields/values.ts';
import { diffValues, sameValue } from '../src/fields/diff.ts';
import { definitionProblems, evaluateObligations } from '../src/fields/obligations.ts';
import { GENERAL_ENCOUNTER } from '../src/forms/general.ts';
import { currentForm, formById } from '../src/forms/registry.ts';
import type { RuleContext } from '../src/fields/rules.ts';
import type { FieldDefinition } from '../src/fields/types.ts';

const ctx = (fields: Record<string, unknown>): RuleContext => ({ fields, actor: {}, patient: {} });
const dx = (over: Record<string, unknown> = {}) => ({
  rank: 'PRIMARY',
  certainty: 'CONFIRMED',
  icd10Code: 'J06.9',
  display: 'Test display',
  ...over,
});

describe('value validation', () => {
  it('numbers, text, choices, dates', () => {
    expect(valueProblem({ type: 'number', min: 0, max: 10, integer: true }, 3)).toBeNull();
    expect(valueProblem({ type: 'number', min: 0, max: 10, integer: true }, 3.5)).toBe('must be a whole number');
    expect(valueProblem({ type: 'number', min: 0, max: 10 }, 11)).toBe('must be between 0 and 10');
    expect(valueProblem({ type: 'number', min: 0, max: 10 }, '3')).toBe('must be a number');
    expect(valueProblem({ type: 'number', min: 0, max: 10 }, null)).toBeNull();
    expect(valueProblem({ type: 'text', maxLength: 3 }, 'abcd')).toBe('is limited to 3 characters');
    expect(valueProblem({ type: 'text', maxLength: 3 }, 4)).toBe('must be text');
    expect(valueProblem({ type: 'text', maxLength: 3 }, 'ab')).toBeNull();
    expect(valueProblem({ type: 'enum', values: ['a'] }, 'b')).toBe('is not one of the allowed choices');
    expect(valueProblem({ type: 'enum', values: ['a'] }, 'a')).toBeNull();
    expect(valueProblem({ type: 'multi', values: ['a', 'b'] }, ['a', 'b'])).toBeNull();
    expect(valueProblem({ type: 'multi', values: ['a', 'b'] }, ['a', 'a'])).toBe(
      'contains a choice that is not allowed',
    );
    expect(valueProblem({ type: 'multi', values: ['a', 'b'] }, 'a')).toBe('contains a choice that is not allowed');
    expect(valueProblem({ type: 'boolean' }, 'yes')).toBe('must be yes or no');
    expect(valueProblem({ type: 'boolean' }, false)).toBeNull();
    expect(valueProblem({ type: 'tri-state' }, 'UNKNOWN')).toBeNull();
    expect(valueProblem({ type: 'tri-state' }, true)).toBe('must be yes, no or unknown');
    expect(valueProblem({ type: 'date' }, '2026-02-30')).toBe('must be a date (YYYY-MM-DD)');
    expect(valueProblem({ type: 'date' }, '2026-02-28')).toBeNull();
    expect(valueProblem({ type: 'date' }, 20260228)).toBe('must be a date (YYYY-MM-DD)');
    expect(valueProblem({ type: 'coded', system: 'LOINC', valueSet: 'x' }, { code: '1', display: 'One' })).toBeNull();
    expect(valueProblem({ type: 'coded', system: 'LOINC', valueSet: 'x' }, { code: '', display: 'One' })).toBe(
      'must be a LOINC concept',
    );
  });

  it('diagnosis lists: exactly one primary, each coded or with an uncoded reason', () => {
    const spec = { type: 'diagnosis-list', maxItems: 2 } as const;
    expect(valueProblem(spec, [dx()])).toBeNull();
    expect(valueProblem(spec, [])).toBeNull();
    expect(valueProblem(spec, 'J06.9')).toBe('must be a list of diagnoses');
    expect(valueProblem(spec, [dx(), dx({ rank: 'SECONDARY' }), dx({ rank: 'SECONDARY' })])).toBe(
      'is limited to 2 diagnoses',
    );
    expect(valueProblem(spec, [dx(), dx()])).toBe('needs exactly one primary diagnosis');
    expect(valueProblem(spec, [dx({ rank: 'SECONDARY' })])).toBe('needs exactly one primary diagnosis');
    expect(valueProblem(spec, ['x'])).toBe('diagnosis 1 is not an entry');
    expect(valueProblem(spec, [dx({ colour: 'red' })])).toBe('diagnosis 1: unknown property colour');
    expect(valueProblem(spec, [dx({ rank: 'MAIN' })])).toBe(
      'diagnosis 1: rank must be PRIMARY, SECONDARY or DIFFERENTIAL',
    );
    expect(valueProblem(spec, [dx({ certainty: 'MAYBE' })])).toBe(
      'diagnosis 1: certainty must be CONFIRMED or PROVISIONAL',
    );
    expect(valueProblem(spec, [dx({ display: ' ' })])).toBe('diagnosis 1: a name is required (up to 300 characters)');
    expect(valueProblem(spec, [dx({ icd10Code: 'j06' })])).toBe('diagnosis 1: not an ICD-10 code');
    expect(valueProblem(spec, [dx({ icd10Code: 'J06.9.1' })])).toBe('diagnosis 1: not an ICD-10 code');
    expect(valueProblem(spec, [dx({ icd10Code: 'J06.' })])).toBe('diagnosis 1: not an ICD-10 code');
    expect(valueProblem(spec, [dx({ icd10Code: 'J06' })])).toBeNull();
    expect(valueProblem(spec, [dx({ snomedCode: '12ab' })])).toBe('diagnosis 1: not a SNOMED CT concept id');
    expect(valueProblem(spec, [dx({ freeText: 'x'.repeat(501) })])).toBe(
      'diagnosis 1: free text is limited to 500 characters',
    );
    expect(valueProblem(spec, [dx({ uncodedReason: '' })])).toBe(
      'diagnosis 1: the uncoded reason is limited to 300 characters',
    );
    expect(valueProblem(spec, [dx({ icd10Code: undefined })])).toBe(
      'diagnosis 1: choose a coded diagnosis or say why it is uncoded',
    );
    expect(valueProblem(spec, [dx({ icd10Code: undefined, uncodedReason: 'Code not yet available' })])).toBeNull();
    expect(valueProblem(spec, [dx({ icd10Code: undefined, snomedCode: '123456' })])).toBeNull();
  });

  it('follow-up: a real date and a purpose', () => {
    const spec = { type: 'follow-up' } as const;
    expect(valueProblem(spec, { dueDate: '2026-11-01', purpose: 'Review' })).toBeNull();
    expect(valueProblem(spec, { dueDate: '2026-11-01', purpose: 'Review', extra: 1 })).toBe(
      'must have a due date and a purpose',
    );
    expect(valueProblem(spec, '2026-11-01')).toBe('must have a due date and a purpose');
    expect(valueProblem(spec, { dueDate: 'soon', purpose: 'Review' })).toBe('due date must be a date (YYYY-MM-DD)');
    expect(valueProblem(spec, { dueDate: '2026-11-01', purpose: '' })).toBe(
      'purpose is required (up to 300 characters)',
    );
  });
});

describe('GENERAL encounter form', () => {
  it('is a well-formed definition and is the GENERAL workspace form', () => {
    expect(definitionProblems(GENERAL_ENCOUNTER)).toEqual([]);
    expect(currentForm('GENERAL')).toBe(GENERAL_ENCOUNTER);
    expect(currentForm('DENTISTRY')).toBeNull();
    expect(formById('general.encounter', 1)).toBe(GENERAL_ENCOUNTER);
    expect(formById('general.encounter', 99)).toBeNull();
    expect(formById('nope', 1)).toBeNull();
  });

  it('an empty encounter is blocked on complaint and diagnosis only; vitals never block', () => {
    expect(evaluateObligations(GENERAL_ENCOUNTER, ctx({}))).toEqual({
      missing: ['core.complaint', 'core.diagnoses'],
      recommended: ['core.impression', 'core.plan'],
      hidden: ['vitals.bmi'],
    });
  });

  it('a weight-based drug makes weight mandatory', () => {
    const base = { 'core.complaint': 'Fever', 'core.diagnoses': [dx()] };
    expect(evaluateObligations(GENERAL_ENCOUNTER, ctx(base)).missing).toEqual([]);
    expect(evaluateObligations(GENERAL_ENCOUNTER, ctx({ ...base, 'rx.weightBasedDrug': true })).missing).toEqual([
      'vitals.weight',
    ]);
  });

  it('drafts: unknown, computed and invalid fields are refused; valid values kept', () => {
    expect(
      checkDraft(GENERAL_ENCOUNTER, {
        'core.complaint': 'Fever for three days',
        'vitals.weight': 61.5,
        'vitals.pulse': 72.5,
        'vitals.bmi': 22,
        'core.secret': 'x',
        'core.plan': null,
      }),
    ).toEqual({
      values: { 'core.complaint': 'Fever for three days', 'vitals.weight': 61.5 },
      errors: {
        'vitals.pulse': 'must be a whole number',
        'vitals.bmi': 'is computed and cannot be entered',
        'core.secret': 'is not a field of this form',
      },
    });
    const ro = {
      ...GENERAL_ENCOUNTER,
      fields: [{ ...(GENERAL_ENCOUNTER.fields[0] as FieldDefinition), editable: false }],
    };
    expect(checkDraft(ro, { 'core.complaint': 'x' }).errors).toEqual({ 'core.complaint': 'is read-only' });
  });
});

describe('version diff', () => {
  it('reports added, removed and changed fields in form order', () => {
    const before = {
      'core.plan': 'Rest',
      'core.complaint': 'Fever',
      'core.diagnoses': [dx()],
      'x.legacy': 1,
      'vitals.pulse': 70,
    };
    const after = {
      'core.complaint': 'Fever and cough',
      'core.diagnoses': [{ ...dx(), display: 'Test display' }],
      'vitals.weight': 60,
      'z.new': true,
      'vitals.pulse': null,
    };
    expect(diffValues(GENERAL_ENCOUNTER, before, after)).toEqual([
      { id: 'core.complaint', label: 'Chief complaint', kind: 'changed', before: 'Fever', after: 'Fever and cough' },
      { id: 'vitals.weight', label: 'Weight', kind: 'added', before: null, after: 60 },
      { id: 'vitals.pulse', label: 'Pulse', kind: 'removed', before: 70, after: null },
      { id: 'core.plan', label: 'Plan', kind: 'removed', before: 'Rest', after: null },
      { id: 'x.legacy', label: 'x.legacy', kind: 'removed', before: 1, after: null },
      { id: 'z.new', label: 'z.new', kind: 'added', before: null, after: true },
    ]);
  });
  it('compares JSON values structurally', () => {
    expect(sameValue({ a: 1, b: [1, { c: 2 }] }, { b: [1, { c: 2 }], a: 1 })).toBe(true);
    expect(sameValue({ a: 1, x: undefined }, { a: 1 })).toBe(true);
    expect(sameValue({ a: 1 }, { a: 2 })).toBe(false);
    expect(sameValue({ a: 1 }, { b: 1 })).toBe(false);
    expect(sameValue([1], { 0: 1 })).toBe(false);
    expect(sameValue([1, 2], [1])).toBe(false);
    expect(sameValue(null, {})).toBe(false);
    expect(sameValue(1, '1')).toBe(false);
  });
});
