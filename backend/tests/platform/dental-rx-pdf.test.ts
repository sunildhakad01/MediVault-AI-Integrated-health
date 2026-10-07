// Phase 10e (§7.3 Dental Rx, PDF): diagnosis, teeth, procedures, medicines through the base
// engine, post-operative / diet / oral-hygiene instructions and the review date are snapshotted,
// and the rendered PDF carries them.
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

const dental: RxPrintable = {
  template: 'DENTAL',
  templateData: {
    diagnoses: [{ rank: 'PRIMARY', display: 'Fixture concept', icd10Code: 'K02.1' }],
    teeth: [16, 36],
    procedures: ['Restoration 16 (O_I)', 'Crown 36'],
    postOp: 'Do not eat for one hour.',
    diet: 'Soft food today.',
    oralHygiene: 'Brush twice a day with a soft brush.',
    reviewDate: '2026-11-04',
  },
  items: [
    item({
      drugText: 'Synthetic analgesic',
      strength: '400 mg',
      form: 'tablet',
      dose: 400,
      doseUnit: 'mg',
      timesPerDay: 3,
      durationDays: 3,
      timing: 'after food',
    }),
    item({
      drugText: 'Synthetic mouthwash',
      strength: '0.2%',
      form: 'mouthwash',
      instructions: 'Rinse 10 mL for 1 minute',
      timesPerDay: 2,
      durationDays: 7,
    }),
  ],
  medicines: [],
  specialInstructions: null,
  followUpDate: null,
};

const doc = (sections: ReturnType<typeof rxSections>) => ({
  title: 'Prescription RX-FIXTURE',
  documentId: '01a10f00-0000-7000-8000-00000000d0e0',
  documentVersion: 2,
  hashPrefix: '0123456789abcdef',
  date: new Date('2026-10-07T05:30:00Z'),
  hospital: { name: 'Synthetic Hospital A', address: '1 Test Road, Pune', phone: null },
  clinician: {
    name: 'Synthetic Dentist',
    qualification: 'BDS',
    registration: 'Test Dental Council 12345',
    specialization: 'Dentistry',
  },
  patient: { name: 'Synthetic Patient', mrn: 'MV-0000000000', ageSex: '46 y · Male' },
  notice: null,
  sections,
  signature: null,
});

describe('Dental Rx PDF', () => {
  test('sections snapshot: diagnosis, treatment (teeth, procedures), medicines, instructions, review', () => {
    const s = rxSections(dental);
    expect(s.map((x) => x.heading)).toEqual(['Diagnosis', 'Treatment', 'Rx', 'Instructions for you', 'Review']);
    expect(s).toMatchSnapshot();
  });

  test('the rendered PDF carries every dental section', async () => {
    const text = textOf(await renderPdf(doc(rxSections(dental))));
    for (const t of [
      'K02.1',
      'Teeth (FDI)',
      '16, 36',
      'Restoration 16 (O_I); Crown 36',
      'Synthetic analgesic 400 mg tablet',
      'Rinse 10 mL for 1 minute',
      'After the procedure',
      'Cleaning your teeth',
      'Review',
      '2026-11-04',
    ])
      expect(text, t).toContain(t);
  });
});
