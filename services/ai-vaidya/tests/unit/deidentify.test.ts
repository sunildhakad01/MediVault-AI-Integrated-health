import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createDeidentifier, relative } = require('../../core/deidentify.js');

const NOW = new Date('2026-10-17T10:00:00Z').getTime();

describe('de-identification (Phase 11.2)', () => {
  const known = [
    { kind: 'PATIENT', value: 'Ramesh Kumar Yadav' },
    { kind: 'PERSON', value: 'Anita Deshmukh' },
    { kind: 'HOSPITAL', value: 'Sanjeevani Hospital' },
    { kind: 'PHONE', value: '+91 98765 43210' },
    { kind: 'ADDRESS', value: '14 MG Road, Indore' },
  ];

  it('replaces known identifiers, their name parts and typed patterns with stable placeholders', () => {
    const d = createDeidentifier({ known, now: NOW });
    const out = d.redact(
      'Ramesh Kumar Yadav (Ramesh) of 14 MG Road, Indore, phone 9876543210, email ramesh.y@example.com, ' +
        'MRN MV-7K2M9QX4PB, ABHA 91-2345-6789-0123, Aadhaar 2345 6789 0123, abha ramesh.y@abdm, ' +
        'saw Dr Anita Deshmukh and Smt. Sunita Devi at Sanjeevani Hospital; call +91 99887 76655.',
    );
    for (const leaked of [
      'Ramesh',
      'Yadav',
      'MG Road',
      '9876543210',
      'ramesh.y@example.com',
      'MV-7K2M9QX4PB',
      '91-2345-6789-0123',
      '2345 6789 0123',
      'ramesh.y@abdm',
      'Anita',
      'Deshmukh',
      'Sunita',
      'Sanjeevani',
      '99887 76655',
    ])
      expect(out).not.toContain(leaked);
    expect(out).toContain('[PATIENT] ([PATIENT])');
    expect(out).toContain('Dr [PERSON_1]');
    expect(out).toContain('Smt [PERSON_');
    expect(out).toContain('[HOSPITAL_1]');
    // The same value always gets the same placeholder.
    expect(d.redact('Ramesh again')).toBe('[PATIENT] again');
  });

  it('turns dates into relative time and restores them in the answer', () => {
    const d = createDeidentifier({ now: NOW });
    const out = d.redact('BP high on 12/03/2026, sugar on 2026-09-17 and on 3 October 2026; review March 1, 2027.');
    expect(out).not.toMatch(/2026|2027/);
    expect(out).toContain('about 7 months ago');
    expect(out).toContain('about 4 weeks ago');
    expect(out).toContain('in about 4 months');
    const answer = 'Your reading from [DATE_1, about 7 months ago] was high.';
    expect(d.reidentify(answer)).toBe('Your reading from 12/03/2026 was high.');
    expect(relative(new Date(Date.UTC(2026, 9, 17)), NOW)).toBe('today');
  });

  it('re-identifies placeholders in the answer, and leaves ordinary medical text alone', () => {
    const d = createDeidentifier({ known, now: NOW });
    d.redact('Ramesh Kumar Yadav asked about Sanjeevani Hospital');
    expect(d.reidentify('[PATIENT] should go back to [HOSPITAL_1].')).toBe(
      'Ramesh Kumar Yadav should go back to Sanjeevani Hospital.',
    );
    // Lab values, doses and counts are not identifiers.
    const text = 'Platelets 150000, HbA1c 7.2 %, metformin 500 mg twice daily for 90 days, BP 140/90.';
    expect(d.redact(text)).toBe(text);
    // A placeholder the model invents is left as it is, never filled with another value.
    expect(d.reidentify('[PERSON_9]')).toBe('[PERSON_9]');
  });

  it('walks the patient context: every string redacted, numbers kept', () => {
    const d = createDeidentifier({ known, now: NOW });
    const ctx = d.redactDeep({
      patient_age: 46,
      allergies: ['Penicillin — urticaria'],
      vitals: { systolic_bp: 150, date: '2026-10-10' },
      current_medications: [{ name: 'Amlodipine', prescribed_date: '2026-07-01' }],
    });
    expect(ctx.patient_age).toBe(46);
    expect(ctx.vitals.systolic_bp).toBe(150);
    expect(JSON.stringify(ctx)).not.toMatch(/2026-/);
    expect(ctx.vitals.date).toMatch(/^\[DATE_\d+, about 7 days ago\]$/);
  });
});
