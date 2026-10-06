// Phase 10d (§7.2 acceptance "Rx PDF snapshot test"): what a Dermatology Rx prints — diagnosis,
// topical treatment with where to apply it, systemic treatment, patient instructions and the
// follow-up plan — is snapshotted, and the rendered PDF carries it.
import { describe, expect, test } from 'vitest';
import { inflateSync } from 'node:zlib';
import { rxSections, type RxItemRow, type RxPrintable } from '../../src/modules/documents/render.ts';
import { renderPdf } from '../../src/modules/documents/pdf.ts';

function textOf(pdf: Buffer): string {
  const raw = pdf.toString('latin1');
  const out: string[] = [];
  const re = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  for (let m = re.exec(raw); m; m = re.exec(raw)) {
    let body: string;
    try {
      body = inflateSync(Buffer.from(m[1] as string, 'latin1')).toString('latin1');
    } catch {
      continue; // not a Flate stream
    }
    for (const h of body.matchAll(/<([0-9a-fA-F]+)>/g)) out.push(Buffer.from(h[1] as string, 'hex').toString('latin1'));
    out.push('\n');
  }
  return out.join('');
}

const item = (over: Partial<RxItemRow>): RxItemRow => ({
  drugText: 'Synthetic drug',
  strength: null,
  form: null,
  route: null,
  dose: null,
  doseUnit: null,
  timesPerDay: null,
  intervalHours: null,
  timing: null,
  durationDays: null,
  quantity: null,
  prn: false,
  instructions: null,
  indication: null,
  category: null,
  applicationSites: null,
  taper: null,
  ...over,
});

const derm: RxPrintable = {
  template: 'DERMATOLOGY',
  templateData: {
    diagnoses: [
      { rank: 'PRIMARY', display: 'Fixture concept A', icd10Code: 'L40.0' },
      { rank: 'DIFFERENTIAL', display: 'Fixture concept B', icd10Code: null },
    ],
    advice: {
      skincare: 'Use a mild soap-free cleanser.',
      sunscreen: 'Apply a broad-spectrum sunscreen every morning.',
      warningSigns: 'Return if the rash spreads quickly or blisters.',
    },
    followUp: {
      dueDate: '2026-11-04',
      purpose: 'Review response',
      scores: ['PASI', 'BSA'],
      photographs: true,
      investigations: 'Fasting lipids',
    },
  },
  items: [
    item({
      drugText: 'Synthetic topical',
      strength: '0.05%',
      form: 'ointment',
      category: 'TOPICAL',
      timesPerDay: 2,
      durationDays: 14,
      instructions: 'Thin layer',
      taper: 'Once daily for the second week',
      applicationSites: [{ region: 'forearm', side: 'BILATERAL' }, { region: 'scalp' }],
    }),
    item({
      drugText: 'Synthetic systemic',
      strength: '10 mg',
      form: 'capsule',
      route: 'oral',
      category: 'SYSTEMIC',
      dose: 10,
      doseUnit: 'mg',
      timesPerDay: 1,
      durationDays: 30,
      timing: 'after food',
      indication: 'Fixture indication',
    }),
  ],
  medicines: [],
  specialInstructions: null,
  followUpDate: null,
};

const doc = (sections: ReturnType<typeof rxSections>) => ({
  title: 'Prescription RX-FIXTURE',
  documentId: '01a10f00-0000-7000-8000-00000000d0d0',
  documentVersion: 2,
  hashPrefix: '0123456789abcdef',
  date: new Date('2026-10-07T05:30:00Z'),
  hospital: { name: 'Synthetic Hospital A', address: '1 Test Road, Pune', phone: null },
  clinician: {
    name: 'Synthetic Dermatologist',
    qualification: 'MD',
    registration: 'Test Council 12345',
    specialization: 'Dermatology',
  },
  patient: { name: 'Synthetic Patient', mrn: 'MV-0000000000', ageSex: '24 y · Female' },
  notice: null,
  sections,
  signature: null,
});

describe('Dermatology Rx PDF', () => {
  test('sections snapshot: diagnosis, topical (where), systemic, instructions, follow-up', () => {
    expect(rxSections(derm)).toMatchSnapshot();
  });

  test('the rendered PDF carries every dermatology section', async () => {
    const text = textOf(await renderPdf(doc(rxSections(derm))));
    for (const s of [
      'Diagnosis',
      'Fixture concept A',
      'L40.0',
      'Topical treatment',
      'Synthetic topical 0.05% ointment',
      'Forearm (both)',
      'Scalp',
      'Taper: Once daily for the second week',
      'Systemic treatment',
      'For Fixture indication',
      'Instructions for you',
      'Sun protection',
      'When to seek help',
      'Follow-up',
      'Scores to reassess',
      'PASI, BSA',
      'Fasting lipids',
    ])
      expect(text, s).toContain(s);
  });

  test('a general prescription keeps the general layout', () => {
    const general = rxSections({ ...derm, template: 'GENERAL', templateData: null });
    expect(general.map((s) => s.heading)).toEqual(['Rx']);
    expect(general[0]?.table?.rows[0]?.[1]).toBe('Synthetic topical 0.05% ointment');
  });
});
