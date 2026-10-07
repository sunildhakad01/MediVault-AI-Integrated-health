// Generated clinical documents (brief §6 Phase 9 "Documents"). The API queues a render when
// an encounter version is signed or a prescription is issued (outbox, same transaction); the
// worker renders the PDF, stores it encrypted and records it as a GENERATED clinical document
// naming its kind, source and source version. Rendering the same source version again is a
// no-op, so a redelivered event never makes a second document.
import { createHash } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import { formById } from '@medivault/clinical-core/forms';
import { age, LA_LIMITS } from '@medivault/clinical-core/calc';
import type { DiagnosisEntry, FieldDefinition, FollowUpEntry, RecallEntry } from '@medivault/clinical-core/fields';
import { MEAL_SLOTS, orderedMeals, type DietPlanContent } from '@medivault/clinical-core/nutrition';
import { dosageText, homeProgramme, type RehabPlanContent } from '@medivault/clinical-core/physio';
import { BODY_CHART, siteLabel, type Annotation } from '@medivault/clinical-core/diagrams';
import { CRISIS_LINES, MODALITY_LABELS, type TreatmentPlanContent } from '@medivault/clinical-core/psych';
import { ADVICE_SECTIONS, applicationSiteLabel, type ApplicationSite } from '@medivault/clinical-core/derm';
import {
  itemText,
  procedureText,
  SEXTANT_LABELS,
  type OdontogramContent,
  type PerioSummary,
  type ProcedureRecord,
} from '@medivault/clinical-core/dental';
import { DIET_LABELS } from './diet-labels.ts';
import { canonicalJSON } from '../../platform/audit/chain.ts';
import { uuidv7 } from '../../platform/http/errors.ts';
import { enqueue } from '../../platform/outbox/outbox.ts';
import { decryptFile, storeGenerated } from '../../platform/files/store.ts';
import { versionValues } from '../encounters/content.ts';
import { istDate, renderPdf, type DocModel, type DocSection } from './pdf.ts';

type Db = PrismaClient | Prisma.TransactionClient;

export type DocumentKind = 'ENCOUNTER_SUMMARY' | 'GENERAL_RX' | 'DIET_PLAN' | 'REHAB_PLAN' | 'TREATMENT_PLAN';
export interface RenderEvent {
  kind: DocumentKind;
  sourceId: string;
  sourceVersion: number;
}

const TITLES: Record<DocumentKind, string> = {
  ENCOUNTER_SUMMARY: 'Encounter summary',
  GENERAL_RX: 'Prescription',
  DIET_PLAN: 'Diet plan',
  REHAB_PLAN: 'Exercise plan',
  TREATMENT_PLAN: 'Therapy plan',
};

/** Queues a render inside the caller's transaction (delivered by the worker after commit). */
export const queueRender = (db: Db, e: RenderEvent, hospitalId: string) =>
  enqueue(db, 'document.render', e, hospitalId, `render:${e.kind}:${e.sourceId}:${e.sourceVersion}`);

const ageSex = (dob: Date | null, gender: string | null, on: Date) => {
  const a = dob ? age(dob.toISOString().slice(0, 10), on.toISOString().slice(0, 10)) : null;
  const parts = [
    a?.ok ? `${a.value.years} y` : null,
    gender ? gender.charAt(0).toUpperCase() + gender.slice(1).toLowerCase() : null,
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : null;
};

/** A data-URL signature image (PNG/JPEG) as bytes; anything else is left out. */
function signatureBytes(url: string | null): Buffer | null {
  const m = url?.match(/^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=]+)$/);
  return m?.[2] ? Buffer.from(m[2], 'base64') : null;
}

/** The clinician's signature: the file in the encrypted store (Phase 10f), else a legacy data URL. */
async function signatureOf(
  db: Db,
  d: { signatureFileId?: string | null; digitalSignatureUrl: string | null },
): Promise<Buffer | null> {
  if (d.signatureFileId) {
    const parts: Buffer[] = [];
    for await (const piece of decryptFile(db, d.signatureFileId)) parts.push(piece);
    return Buffer.concat(parts);
  }
  return signatureBytes(d.digitalSignatureUrl);
}

const clinicianOf = (d: {
  fullName: string;
  degree: string | null;
  specialization: string | null;
  medicalCouncil: string | null;
  medicalCouncilRegNo: string | null;
}) => ({
  name: d.fullName,
  qualification: d.degree,
  specialization: d.specialization,
  registration: d.medicalCouncilRegNo ? [d.medicalCouncil, d.medicalCouncilRegNo].filter(Boolean).join(' ') : null,
});

const doctorSelect = {
  fullName: true,
  degree: true,
  specialization: true,
  medicalCouncil: true,
  medicalCouncilRegNo: true,
  digitalSignatureUrl: true,
  signatureFileId: true,
} as const;
const patientSelect = { id: true, fullName: true, uniquePatientId: true, dob: true, gender: true } as const;
const hospitalSelect = { id: true, name: true, addressLine1: true, city: true, phone: true } as const;
const addressOf = (h: { addressLine1: string; city: string }) =>
  [h.addressLine1, h.city].filter(Boolean).join(', ') || null;

interface Prepared {
  model: Omit<DocModel, 'documentId' | 'hashPrefix'>;
  patientId: string;
  hospitalId: string;
  createdBy: string;
  documentDate: Date;
  /** As listed in the patient's documents. */
  listTitle: string;
  filePrefix: string;
  category: 'prescription' | 'other';
  sourceType: 'encounter' | 'prescription' | 'diet_plan' | 'rehab_plan' | 'treatment_plan';
}

const SECTION_TITLES: Record<string, string> = {
  complaint: 'Chief complaint',
  intake: 'Goal',
  vitals: 'Vitals',
  anthropometry: 'Anthropometry',
  dietary: 'Dietary history',
  pattern: 'Dietary pattern',
  lifestyle: 'Lifestyle',
  screening: 'Screening',
  analysis: 'Nutrition analysis (computed)',
  assessment: 'Assessment',
  plan: 'Plan',
};
/** Physiotherapy section headings (the same section keys mean different things per workspace). */
const PHYSIO_SECTION_TITLES: Record<string, string> = {
  intake: 'Intake',
  safety: 'Precautions and flags',
  pain: 'Pain',
  examination: 'Examination',
  neuro: 'Neurological screen',
  outcomes: 'Outcome measures',
  session: 'Session',
};
const PSYCH_SECTION_TITLES: Record<string, string> = {
  intake: 'Intake',
  assessment: 'Assessment',
  formulation: 'Formulation',
  session: 'Session',
};
const DERM_SECTION_TITLES: Record<string, string> = {
  intake: 'Intake',
  examination: 'Examination',
  scores: 'Scores',
  procedure: 'Procedures',
  systemic: 'Systemic treatment',
  advice: 'Advice',
};
const DENTAL_SECTION_TITLES: Record<string, string> = {
  history: 'Dental history',
  trauma: 'Trauma',
  habits: 'Habits',
  mucosa: 'Oral mucosa (cancer / OSMF screen)',
  medical: 'Medical history',
  perio: 'Periodontal diagnosis',
  advice: 'Instructions',
  followup: 'Follow-up',
};
const TITLES_BY_WORKSPACE: Record<string, Record<string, string>> = {
  PHYSIOTHERAPY: PHYSIO_SECTION_TITLES,
  PSYCHOLOGY: PSYCH_SECTION_TITLES,
  DERMATOLOGY: DERM_SECTION_TITLES,
  DENTISTRY: DENTAL_SECTION_TITLES,
};
/** Psychology sections never printed in the summary the patient receives (§7.4: no raw risk notes). */
const PSYCH_PRIVATE_SECTIONS = new Set(['risk', 'trauma']);

/** "NON_VEGETARIAN" / "very_active" → "Non vegetarian" / "Very active". */
export const human = (code: string) => {
  const t = code.replace(/_/g, ' ').toLowerCase();
  return t.charAt(0).toUpperCase() + t.slice(1);
};
const UNIT: Record<string, string> = {
  Cel: '°C',
  'mm[Hg]': 'mmHg',
  '{score}': '',
  '{level}': '',
  '{persons}': '',
  'kg/m2': 'kg/m²',
  d: 'days',
};
/** A recorded value as printed: choices as words, numbers with their unit, text as written. */
function display(v: unknown, f: FieldDefinition): string {
  if (typeof v === 'number') {
    const u = f.unit === undefined ? '' : (UNIT[f.unit] ?? f.unit);
    return u ? `${v} ${u}` : String(v);
  }
  const choice = f.value.type === 'enum' || f.value.type === 'multi' || f.value.type === 'tri-state';
  if (Array.isArray(v)) return v.map((x) => (choice && typeof x === 'string' ? human(x) : String(x))).join(', ');
  if (typeof v === 'string') return choice ? human(v) : v;
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  return JSON.stringify(v);
}
/** A 'rows' value as a printed table, its columns in definition order. */
function rowsTable(f: FieldDefinition, rows: Array<Record<string, unknown>>): NonNullable<DocSection['table']> | null {
  if (f.value.type !== 'rows' || !rows.length) return null;
  const cols = f.value.columns.filter((c) =>
    rows.some((r) => r[c.id] !== undefined && r[c.id] !== null && r[c.id] !== ''),
  );
  const cell = (v: unknown, enumCol: boolean, unit?: string) => {
    if (v === undefined || v === null) return '';
    if (typeof v === 'boolean') return v ? 'Yes' : 'No';
    if (enumCol && typeof v === 'string') return human(v);
    return `${String(v)}${unit === 'deg' ? '°' : unit ? ` ${unit}` : ''}`;
  };
  return {
    columns: cols.map((c) => c.label),
    widths: cols.map(() => 1 / cols.length),
    rows: rows.map((r) => cols.map((c) => cell(r[c.id], c.value.type === 'enum', c.unit))),
  };
}
/** Body-chart findings as a table (site, finding, intensity, note); coordinates stay in the record. */
function chartTable(list: Annotation[]): NonNullable<DocSection['table']> {
  return {
    columns: ['Site', 'View', 'Finding', 'Intensity', 'Note'],
    widths: [0.28, 0.12, 0.18, 0.12, 0.3],
    rows: list.map((a) => [
      siteLabel(BODY_CHART, a),
      human(a.view),
      `${human(a.finding)}${a.kind === 'arrow' ? ' (radiating)' : ''}`,
      a.intensity === undefined ? '' : `${a.intensity}/10`,
      a.note ?? '',
    ]),
  };
}
function recallTable(r: Record<string, RecallEntry>): NonNullable<DocSection['table']> {
  const rows: string[][] = [];
  for (const slot of MEAL_SLOTS) {
    const e = r[slot];
    if (!e) continue;
    for (const [i, it] of e.items.entries())
      rows.push([
        i === 0 ? human(slot) : '',
        i === 0 ? (e.time ?? '') : '',
        it.food,
        [it.quantity, it.unit].filter((x) => x !== undefined).join(' '),
      ]);
  }
  return { columns: ['Meal', 'Time', 'Food', 'Amount'], widths: [0.2, 0.12, 0.43, 0.25], rows };
}

/** The dental record of the visit: odontogram (this version), procedures, periodontal summary. */
async function dentalSections(db: Db, encounterId: string): Promise<DocSection[]> {
  const [chart, procs, perio] = await Promise.all([
    db.dentalOdontogramVersion.findUnique({ where: { encounterId }, select: { versionNo: true, content: true } }),
    db.dentalProcedure.findMany({
      where: { encounterId, voidedAt: null },
      orderBy: { createdAt: 'asc' },
      select: {
        type: true,
        teeth: true,
        surfaces: true,
        laAgent: true,
        laCartridges: true,
        laCartridgeVolumeMl: true,
        laTotalMg: true,
        consentReference: true,
      },
    }),
    db.dentalPerioChart.findUnique({ where: { encounterId }, select: { summary: true } }),
  ]);
  const out: DocSection[] = [];
  const content = (chart?.content ?? null) as unknown as OdontogramContent | null;
  const rows = (content?.teeth ?? []).flatMap((t) =>
    t.items
      .map((i) => [String(t.tooth), itemText(i)])
      .concat(t.mobility ? [[String(t.tooth), `Mobility ${t.mobility}`]] : []),
  );
  if (chart && rows.length)
    out.push({
      heading: `Odontogram (version ${chart.versionNo}, FDI)`,
      table: { columns: ['Tooth', 'Finding / treatment'], widths: [0.15, 0.85], rows },
    });
  if (procs.length)
    out.push({
      heading: 'Procedures',
      table: {
        columns: ['Procedure', 'Local anaesthetic', 'Consent'],
        widths: [0.5, 0.32, 0.18],
        rows: procs.map((p) => [
          procedureText({
            type: p.type as ProcedureRecord['type'],
            teeth: p.teeth,
            surfaces: p.surfaces as ProcedureRecord['surfaces'],
          }),
          p.laAgent
            ? `${LA_LIMITS.agents.find((x) => x.id === p.laAgent)?.label ?? p.laAgent}: ${p.laCartridges} × ${Number(p.laCartridgeVolumeMl)} mL = ${Number(p.laTotalMg)} mg`
            : '—',
          p.consentReference,
        ]),
      },
    });
  const s = perio?.summary as unknown as PerioSummary | undefined;
  if (s)
    out.push({
      heading: 'Periodontal chart',
      rows: [
        ['Bleeding on probing', s.bopPct === null ? '—' : `${s.bopPct} %`],
        ['Plaque', s.plaquePct === null ? '—' : `${s.plaquePct} %`],
        ['Sites ≥ 4 mm / ≥ 6 mm', `${s.sitesPd4Plus} / ${s.sitesPd6Plus}`],
        ['Worst interdental CAL', s.worstInterdentalCalMm === null ? '—' : `${s.worstInterdentalCalMm} mm`],
        ...s.sextants
          .filter((x) => x.teeth)
          .map((x): [string, string] => [
            SEXTANT_LABELS[x.sextant],
            `worst PD ${x.worstPdMm ?? '—'} mm${x.bleeding ? ', bleeding' : ''}${x.furcation ? ', furcation' : ''}`,
          ]),
      ],
    });
  return out;
}

async function encounterSummary(db: Db, e: RenderEvent): Promise<Prepared> {
  const enc = await db.encounter.findUniqueOrThrow({
    where: { id: e.sourceId },
    select: {
      id: true,
      recordId: true,
      formDefinitionId: true,
      formDefinitionVersion: true,
      clinician: { select: doctorSelect },
      patient: { select: patientSelect },
      hospital: { select: hospitalSelect },
    },
  });
  const form = formById(enc.formDefinitionId, enc.formDefinitionVersion);
  if (!form || !enc.recordId) throw new Error('render: encounter has no signed record');
  const v = await db.clinicalRecordVersion.findUniqueOrThrow({
    where: { recordId_versionNo: { recordId: enc.recordId, versionNo: e.sourceVersion } },
    select: {
      signedAt: true,
      signedBy: true,
      contentHash: true,
      amendmentReason: true,
      sections: { select: { sectionKey: true, content: true } },
      diagnoses: {
        select: {
          position: true,
          rank: true,
          certainty: true,
          icd10Code: true,
          snomedCode: true,
          display: true,
          freeText: true,
          uncodedReason: true,
        },
      },
      observations: {
        select: { codeSystem: true, code: true, display: true, valueNumeric: true, unit: true, provenance: true },
      },
    },
  });
  const followUp = await db.followUp.findFirst({
    where: { encounterId: enc.id, createdAt: { lte: v.signedAt } },
    orderBy: { createdAt: 'desc' },
    select: { dueDate: true, purpose: true },
  });
  const fu: FollowUpEntry | null = followUp
    ? { dueDate: followUp.dueDate.toISOString().slice(0, 10), purpose: followUp.purpose }
    : null;
  const { values, computed } = versionValues(form, {
    sections: v.sections,
    diagnoses: v.diagnoses as Array<DiagnosisEntry & { position: number }>,
    observations: v.observations,
    followUp: fu,
  });
  const sections: DocSection[] = [];
  // Every section of the form in its own order, with the values that were recorded.
  const psych = form.workspace === 'PSYCHOLOGY';
  for (const key of [...new Set(form.fields.map((f) => f.section))]) {
    if (psych && PSYCH_PRIVATE_SECTIONS.has(key)) continue;
    const rows: Array<[string, string]> = [];
    const tables: DocSection[] = [];
    for (const f of form.fields.filter((x) => x.section === key)) {
      if (f.storage.kind === 'column') continue; // diagnoses and follow-up below
      const c = computed[f.id];
      const raw = c ? c.value : values[f.id];
      if (raw === undefined || raw === null) continue;
      if (f.value.type === 'recall') {
        tables.push({ heading: f.label, table: recallTable(raw as Record<string, RecallEntry>) });
        continue;
      }
      if (f.value.type === 'rows') {
        const t = rowsTable(f, raw as Array<Record<string, unknown>>);
        if (t) tables.push({ heading: f.label, table: t });
        continue;
      }
      if (f.value.type === 'diagram') {
        if ((raw as Annotation[]).length) tables.push({ heading: f.label, table: chartTable(raw as Annotation[]) });
        continue;
      }
      rows.push([`${f.label}${c ? ' (computed)' : ''}`, display(raw, f)]);
    }
    const titles = { ...SECTION_TITLES, ...(TITLES_BY_WORKSPACE[form.workspace] ?? {}) };
    if (rows.length) sections.push({ heading: titles[key] ?? key, rows });
    sections.push(...tables);
  }
  if (form.workspace === 'DENTISTRY') sections.push(...(await dentalSections(db, enc.id)));
  if (psych)
    sections.push({
      heading: 'If you need help now',
      paragraphs: CRISIS_LINES.map((c) => `${c.name}: ${c.number} (free, 24 hours)`),
    });
  const dx = [...v.diagnoses].sort((a, b) => a.position - b.position);
  if (dx.length)
    sections.push({
      heading: 'Diagnosis',
      table: {
        columns: ['Rank', 'Diagnosis', 'Code', 'Certainty'],
        widths: [0.16, 0.5, 0.18, 0.16],
        rows: dx.map((d) => [
          human(d.rank),
          [d.display, d.freeText].filter(Boolean).join(' — '),
          [d.icd10Code && `ICD-10 ${d.icd10Code}`, d.snomedCode && `SNOMED ${d.snomedCode}`]
            .filter(Boolean)
            .join(', ') || `Uncoded: ${d.uncodedReason ?? ''}`,
          human(d.certainty),
        ]),
      },
    });
  if (fu)
    sections.push({
      heading: 'Follow-up',
      rows: [
        ['Due', fu.dueDate],
        ['Purpose', fu.purpose],
      ],
    });
  sections.push({
    heading: 'Record',
    rows: [
      ['Version', String(e.sourceVersion)],
      ['Content hash', v.contentHash],
    ],
  });
  return {
    model: {
      title: TITLES.ENCOUNTER_SUMMARY,
      documentVersion: e.sourceVersion,
      date: v.signedAt,
      hospital: { name: enc.hospital.name, address: addressOf(enc.hospital), phone: enc.hospital.phone || null },
      clinician: clinicianOf(enc.clinician),
      patient: {
        name: enc.patient.fullName,
        mrn: enc.patient.uniquePatientId,
        ageSex: ageSex(enc.patient.dob, enc.patient.gender, v.signedAt),
      },
      notice: v.amendmentReason ? `Amended record (version ${e.sourceVersion}): ${v.amendmentReason}` : null,
      sections,
      signature: await signatureOf(db, enc.clinician),
    },
    patientId: enc.patient.id,
    hospitalId: enc.hospital.id,
    createdBy: v.signedBy,
    documentDate: v.signedAt,
    // Dated, so a patient's list tells encounters apart.
    listTitle: `${TITLES.ENCOUNTER_SUMMARY}, ${istDate(v.signedAt)} (v${e.sourceVersion})`,
    filePrefix: 'Encounter-summary',
    category: 'other',
    sourceType: 'encounter',
  };
}

export interface RxItemRow {
  drugText: string;
  strength: string | null;
  form: string | null;
  route: string | null;
  dose: Prisma.Decimal | number | null;
  doseUnit: string | null;
  timesPerDay: number | null;
  intervalHours: Prisma.Decimal | number | null;
  timing: string | null;
  durationDays: number | null;
  quantity: string | null;
  prn: boolean;
  instructions: string | null;
  indication?: string | null;
  category?: string | null;
  applicationSites?: Prisma.JsonValue;
  taper?: string | null;
}
export interface RxPrintable {
  template: string;
  templateData: Prisma.JsonValue;
  items: RxItemRow[];
  medicines: Prisma.JsonValue;
  specialInstructions: string | null;
  followUpDate: Date | null;
}
interface DermTemplateData {
  diagnoses?: Array<{ rank: string; display: string; icd10Code: string | null }>;
  advice?: Partial<Record<string, string>>;
  followUp?: {
    dueDate: string | null;
    purpose: string | null;
    scores: string[];
    photographs: boolean;
    investigations: string | null;
  };
}

const doseOf = (it: RxItemRow) => (it.dose !== null ? `${Number(it.dose)}${it.doseUnit ? ` ${it.doseUnit}` : ''}` : '');
const frequencyOf = (it: RxItemRow) =>
  it.timesPerDay
    ? `${it.timesPerDay}× daily`
    : it.intervalHours
      ? `every ${Number(it.intervalHours)} h`
      : it.prn
        ? 'when needed'
        : '';
const durationOf = (it: RxItemRow) => (it.durationDays ? `${it.durationDays} d` : '');
const medicineOf = (it: RxItemRow) => [it.drugText, it.strength, it.form, it.route].filter(Boolean).join(' ');

/** What a prescription prints (pure — snapshot-tested): the general layout or the dermatology one. */
export function rxSections(rx: RxPrintable): DocSection[] {
  if (rx.template === 'DERMATOLOGY' && rx.items.length) return dermRxSections(rx);
  if (rx.template === 'DENTAL') return dentalRxSections(rx);
  const rows = rx.items.length
    ? rx.items.map((it, i) => [
        String(i + 1),
        medicineOf(it),
        doseOf(it),
        frequencyOf(it),
        durationOf(it),
        [it.timing, it.instructions, it.quantity && `Qty ${it.quantity}`].filter(Boolean).join(' · '),
      ])
    : ((Array.isArray(rx.medicines) ? rx.medicines : []) as Array<Record<string, string | undefined>>).map((m, i) => [
        String(i + 1),
        m.name ?? '',
        m.dose ?? '',
        m.frequency ?? '',
        m.duration ?? '',
        m.instructions ?? '',
      ]);
  const sections: DocSection[] = [
    {
      heading: 'Rx',
      table: {
        columns: ['#', 'Medicine', 'Dose', 'Frequency', 'Duration', 'Instructions'],
        widths: [0.05, 0.33, 0.12, 0.14, 0.1, 0.26],
        rows,
      },
    },
  ];
  if (rx.specialInstructions) sections.push({ heading: 'Advice', paragraphs: [rx.specialInstructions] });
  if (rx.followUpDate)
    sections.push({ heading: 'Follow-up', rows: [['Due', rx.followUpDate.toISOString().slice(0, 10)]] });
  return sections;
}

interface DentalTemplateData {
  diagnoses?: Array<{ rank: string; display: string; icd10Code: string | null }>;
  teeth?: number[];
  procedures?: string[];
  postOp?: string | null;
  diet?: string | null;
  oralHygiene?: string | null;
  reviewDate?: string | null;
}

/** Dental Rx (§7.3): diagnosis, teeth, procedures, medicines, instructions, review date. */
function dentalRxSections(rx: RxPrintable): DocSection[] {
  const data = (rx.templateData ?? {}) as DentalTemplateData;
  const sections: DocSection[] = [];
  if (data.diagnoses?.length)
    sections.push({
      heading: 'Diagnosis',
      table: {
        columns: ['Rank', 'Diagnosis', 'ICD-10'],
        widths: [0.2, 0.6, 0.2],
        rows: data.diagnoses.map((d) => [human(d.rank), d.display, d.icd10Code ?? '—']),
      },
    });
  const about: Array<[string, string]> = [];
  if (data.teeth?.length) about.push(['Teeth (FDI)', data.teeth.join(', ')]);
  if (data.procedures?.length) about.push(['Procedures', data.procedures.join('; ')]);
  if (about.length) sections.push({ heading: 'Treatment', rows: about });
  const general = rxSections({ ...rx, template: 'GENERAL', followUpDate: null });
  sections.push(...general.filter((x) => x.heading !== 'Follow-up'));
  const instructions: Array<[string, string]> = [];
  if (data.postOp) instructions.push(['After the procedure', data.postOp]);
  if (data.diet) instructions.push(['Food and drink', data.diet]);
  if (data.oralHygiene) instructions.push(['Cleaning your teeth', data.oralHygiene]);
  if (instructions.length) sections.push({ heading: 'Instructions for you', rows: instructions });
  const review = data.reviewDate ?? (rx.followUpDate ? rx.followUpDate.toISOString().slice(0, 10) : null);
  if (review) sections.push({ heading: 'Review', rows: [['Due', review]] });
  return sections;
}

/** Dermatology Rx (§7.2): diagnosis, topical (with where), systemic, patient instructions, follow-up. */
function dermRxSections(rx: RxPrintable): DocSection[] {
  const data = (rx.templateData ?? {}) as DermTemplateData;
  const sections: DocSection[] = [];
  if (data.diagnoses?.length)
    sections.push({
      heading: 'Diagnosis',
      table: {
        columns: ['Rank', 'Diagnosis', 'ICD-10'],
        widths: [0.2, 0.6, 0.2],
        rows: data.diagnoses.map((d) => [human(d.rank), d.display, d.icd10Code ?? '—']),
      },
    });
  const topical = rx.items.filter((it) => it.category === 'TOPICAL');
  const systemic = rx.items.filter((it) => it.category !== 'TOPICAL');
  if (topical.length)
    sections.push({
      heading: 'Topical treatment',
      table: {
        columns: ['#', 'Medicine', 'Where', 'How often', 'Duration', 'How to apply'],
        widths: [0.05, 0.25, 0.2, 0.12, 0.1, 0.28],
        rows: topical.map((it, i) => [
          String(i + 1),
          medicineOf(it),
          ((Array.isArray(it.applicationSites) ? it.applicationSites : []) as unknown as ApplicationSite[])
            .map(applicationSiteLabel)
            .join(', '),
          frequencyOf(it),
          durationOf(it),
          [it.instructions, it.taper && `Taper: ${it.taper}`, it.quantity && `Qty ${it.quantity}`]
            .filter(Boolean)
            .join(' · '),
        ]),
      },
    });
  if (systemic.length)
    sections.push({
      heading: 'Systemic treatment',
      table: {
        columns: ['#', 'Medicine', 'Dose', 'Frequency', 'Duration', 'Instructions'],
        widths: [0.05, 0.27, 0.12, 0.14, 0.1, 0.32],
        rows: systemic.map((it, i) => [
          String(i + 1),
          medicineOf(it),
          doseOf(it),
          frequencyOf(it),
          durationOf(it),
          [
            it.indication && `For ${it.indication}`,
            it.timing,
            it.instructions,
            it.taper && `Taper: ${it.taper}`,
            it.quantity && `Qty ${it.quantity}`,
          ]
            .filter(Boolean)
            .join(' · '),
        ]),
      },
    });
  const advice = ADVICE_SECTIONS.flatMap(([k, label]): Array<[string, string]> => {
    const t = data.advice?.[k];
    return t ? [[label, t]] : [];
  });
  if (advice.length) sections.push({ heading: 'Instructions for you', rows: advice });
  if (rx.specialInstructions) sections.push({ heading: 'Advice', paragraphs: [rx.specialInstructions] });
  const fu = data.followUp;
  const fuRows: Array<[string, string]> = [];
  if (fu?.dueDate) fuRows.push(['Due', fu.dueDate]);
  else if (rx.followUpDate) fuRows.push(['Due', rx.followUpDate.toISOString().slice(0, 10)]);
  if (fu?.purpose) fuRows.push(['Purpose', fu.purpose]);
  if (fu?.scores.length) fuRows.push(['Scores to reassess', fu.scores.join(', ')]);
  if (fu?.photographs) fuRows.push(['Photographs', 'Planned']);
  if (fu?.investigations) fuRows.push(['Investigations', fu.investigations]);
  if (fuRows.length) sections.push({ heading: 'Follow-up', rows: fuRows });
  return sections;
}

async function generalRx(db: Db, e: RenderEvent): Promise<Prepared> {
  const rx = await db.prescription.findUniqueOrThrow({
    where: { id: e.sourceId },
    select: {
      id: true,
      status: true,
      version: true,
      issuedAt: true,
      createdAt: true,
      specialInstructions: true,
      followUpDate: true,
      registrationSnapshot: true,
      doctor: { select: { ...doctorSelect, userId: true } },
      patient: { select: patientSelect },
      hospital: { select: hospitalSelect },
      items: {
        orderBy: { position: 'asc' },
        select: {
          drugText: true,
          strength: true,
          form: true,
          route: true,
          dose: true,
          doseUnit: true,
          timesPerDay: true,
          intervalHours: true,
          timing: true,
          durationDays: true,
          quantity: true,
          prn: true,
          instructions: true,
          indication: true,
          category: true,
          applicationSites: true,
          taper: true,
        },
      },
      medicines: true,
      template: true,
      templateData: true,
    },
  });
  if (rx.status !== 'ISSUED') throw new Error('render: prescription is not issued');
  const issuedAt = rx.issuedAt ?? rx.createdAt;
  // The registration printed is the one frozen at issue, not the doctor's current profile.
  const snap = (rx.registrationSnapshot ?? null) as Record<string, string | null> | null;
  const clinician = clinicianOf({
    fullName: snap?.fullName ?? rx.doctor.fullName,
    degree: snap?.degree ?? rx.doctor.degree,
    specialization: snap?.specialization ?? rx.doctor.specialization,
    medicalCouncil: snap?.medicalCouncil ?? rx.doctor.medicalCouncil,
    medicalCouncilRegNo: snap?.medicalCouncilRegNo ?? rx.doctor.medicalCouncilRegNo,
  });
  const sections = rxSections(rx);
  return {
    model: {
      title: `${TITLES.GENERAL_RX} ${rx.id}`,
      documentVersion: e.sourceVersion,
      date: issuedAt,
      hospital: {
        name: snap?.hospitalName ?? rx.hospital.name,
        address: addressOf(rx.hospital),
        phone: rx.hospital.phone || null,
      },
      clinician,
      patient: {
        name: rx.patient.fullName,
        mrn: rx.patient.uniquePatientId,
        ageSex: ageSex(rx.patient.dob, rx.patient.gender, issuedAt),
      },
      notice: null,
      sections,
      signature: await signatureOf(db, rx.doctor),
    },
    patientId: rx.patient.id,
    hospitalId: rx.hospital.id,
    createdBy: rx.doctor.userId ?? 'system',
    documentDate: issuedAt,
    listTitle: `${TITLES.GENERAL_RX} ${rx.id}`,
    filePrefix: 'Prescription',
    category: 'prescription',
    sourceType: 'prescription',
  };
}

/** The patient's diet plan in their chosen language, with household measures (§7.1). */
async function dietPlan(db: Db, e: RenderEvent): Promise<Prepared> {
  const v = await db.nutritionDietPlanVersion.findFirstOrThrow({
    where: { planId: e.sourceId, versionNo: e.sourceVersion, status: { in: ['PUBLISHED', 'SUPERSEDED'] } },
    select: {
      versionNo: true,
      publishedAt: true,
      reasonForChange: true,
      content: true,
      authorUserId: true,
      author: { select: doctorSelect },
      patient: { select: patientSelect },
      hospital: { select: hospitalSelect },
    },
  });
  const c = v.content as unknown as DietPlanContent;
  const L = DIET_LABELS[c.language === 'hi' ? 'hi' : 'en'];
  const publishedAt = v.publishedAt ?? new Date();
  const portion = (it: DietPlanContent['meals'][number]['items'][number]) =>
    `${it.portion} ${L.units[it.unit]}${it.gramsEquivalent ? ` (${it.gramsEquivalent} ${L.grams})` : ''}`;
  const rows: string[][] = [];
  for (const m of orderedMeals(c.meals))
    for (const [i, it] of m.items.entries())
      rows.push([
        i === 0 ? (m.time ?? '') : '',
        i === 0 ? L.slots[m.slot] : '',
        it.food,
        portion(it),
        (it.alternatives ?? []).join(', '),
      ]);
  const sections: DocSection[] = [
    { heading: L.pattern, paragraphs: [L.patterns[c.pattern]] },
    { heading: L.schedule, table: { columns: L.columns, widths: [0.1, 0.18, 0.3, 0.17, 0.25], rows } },
  ];
  const units: Record<string, string> = {
    energyKcal: 'kcal',
    proteinG: 'g',
    carbsG: 'g',
    fatG: 'g',
    fibreG: 'g',
    fluidMl: 'mL',
    goalWeightKg: 'kg',
  };
  const targets = (Object.keys(L.target) as Array<keyof typeof L.target>)
    .filter((k) => c.targets[k] !== undefined)
    .map(
      (k) =>
        [L.target[k], `${c.targets[k]} ${units[k]}${k === 'goalWeightKg' ? '' : ` ${L.perDay}`}`] as [string, string],
    );
  if (targets.length) sections.push({ heading: L.targets, rows: targets });
  if (c.rules.length)
    sections.push({ heading: L.instructions, rows: c.rules.map((r) => [L.rule[r.kind], r.text] as [string, string]) });
  if (c.exercise) sections.push({ heading: L.exercise, paragraphs: [c.exercise] });
  if (c.followUpDate) sections.push({ heading: L.followUp, paragraphs: [c.followUpDate] });
  return {
    model: {
      title: L.title(v.versionNo),
      documentVersion: v.versionNo,
      date: publishedAt,
      hospital: { name: v.hospital.name, address: addressOf(v.hospital), phone: v.hospital.phone || null },
      clinician: clinicianOf(v.author),
      patient: {
        name: v.patient.fullName,
        mrn: v.patient.uniquePatientId,
        ageSex: ageSex(v.patient.dob, v.patient.gender, publishedAt),
      },
      notice: v.reasonForChange ? `${L.reason}: ${v.reasonForChange}` : null,
      sections,
      signature: await signatureOf(db, v.author),
    },
    patientId: v.patient.id,
    hospitalId: v.hospital.id,
    createdBy: v.authorUserId,
    documentDate: publishedAt,
    listTitle: `${TITLES.DIET_PLAN}, ${istDate(publishedAt)} (v${v.versionNo})`,
    filePrefix: 'Diet-plan',
    category: 'other',
    sourceType: 'diet_plan',
  };
}

/** The patient's exercise plan: goals, the home programme with dosage and instructions, supervised work (§7.5). */
async function rehabPlan(db: Db, e: RenderEvent): Promise<Prepared> {
  const v = await db.physioRehabPlanVersion.findFirstOrThrow({
    where: { planId: e.sourceId, versionNo: e.sourceVersion, status: { in: ['PUBLISHED', 'SUPERSEDED'] } },
    select: {
      versionNo: true,
      publishedAt: true,
      reasonForChange: true,
      content: true,
      safety: true,
      authorUserId: true,
      author: { select: doctorSelect },
      patient: { select: patientSelect },
      hospital: { select: hospitalSelect },
    },
  });
  const c = v.content as unknown as RehabPlanContent;
  const publishedAt = v.publishedAt ?? new Date();
  const safety = v.safety as { basis?: { precautions?: Array<{ text: string }> } } | null;
  const precautions = (safety?.basis?.precautions ?? []).map((p) => p.text);
  const exerciseRows = (list: RehabPlanContent['exercises']) =>
    list.map((x, i) => [
      String(i + 1),
      x.name,
      dosageText(x),
      [x.instructions, x.progression && `Progress: ${x.progression}`, x.precautions && `Care: ${x.precautions}`]
        .filter(Boolean)
        .join(' '),
    ]);
  const home = homeProgramme(c);
  const supervised = c.exercises.filter((x) => x.setting === 'SUPERVISED');
  const columns = ['#', 'Exercise', 'Dose', 'How to do it'];
  const widths = [0.05, 0.22, 0.25, 0.48];
  const sections: DocSection[] = [{ heading: 'Goals', paragraphs: c.goals }];
  if (precautions.length) sections.push({ heading: 'Precautions', paragraphs: precautions });
  if (home.length)
    sections.push({ heading: 'Home exercise programme', table: { columns, widths, rows: exerciseRows(home) } });
  if (supervised.length)
    sections.push({
      heading: 'In the clinic (supervised)',
      table: { columns, widths, rows: exerciseRows(supervised) },
    });
  if (c.manualTherapy) sections.push({ heading: 'Manual therapy', paragraphs: [c.manualTherapy] });
  if (c.modalities.length)
    sections.push({
      heading: 'Modalities',
      rows: c.modalities.map((m): [string, string] => [
        human(m.type),
        [
          m.region,
          m.parameters,
          m.durationMin && `${m.durationMin} min`,
          m.sessionsPerWeek && `${m.sessionsPerWeek}/week`,
        ]
          .filter(Boolean)
          .join(' · '),
      ]),
    });
  if (c.education) sections.push({ heading: 'Advice', paragraphs: [c.education] });
  sections.push({
    heading: 'Safety',
    paragraphs: [
      'Stop an exercise and contact your physiotherapist if it causes new or increasing pain, numbness or swelling.',
    ],
  });
  if (c.reviewDate) sections.push({ heading: 'Review', paragraphs: [c.reviewDate] });
  return {
    model: {
      title: `Exercise plan — version ${v.versionNo}`,
      documentVersion: v.versionNo,
      date: publishedAt,
      hospital: { name: v.hospital.name, address: addressOf(v.hospital), phone: v.hospital.phone || null },
      clinician: clinicianOf(v.author),
      patient: {
        name: v.patient.fullName,
        mrn: v.patient.uniquePatientId,
        ageSex: ageSex(v.patient.dob, v.patient.gender, publishedAt),
      },
      notice: v.reasonForChange ? `Changed: ${v.reasonForChange}` : null,
      sections,
      signature: await signatureOf(db, v.author),
    },
    patientId: v.patient.id,
    hospitalId: v.hospital.id,
    createdBy: v.authorUserId,
    documentDate: publishedAt,
    listTitle: `${TITLES.REHAB_PLAN}, ${istDate(publishedAt)} (v${v.versionNo})`,
    filePrefix: 'Exercise-plan',
    category: 'other',
    sourceType: 'rehab_plan',
  };
}

/** The Clinical Treatment Plan (§7.4, replaces a prescription for psychology). */
async function treatmentPlan(db: Db, e: RenderEvent): Promise<Prepared> {
  const v = await db.psychTreatmentPlanVersion.findFirstOrThrow({
    where: { planId: e.sourceId, versionNo: e.sourceVersion, status: { in: ['PUBLISHED', 'SUPERSEDED'] } },
    select: {
      versionNo: true,
      publishedAt: true,
      reasonForChange: true,
      content: true,
      authorUserId: true,
      author: { select: doctorSelect },
      patient: { select: patientSelect },
      hospital: { select: hospitalSelect },
    },
  });
  const c = v.content as unknown as TreatmentPlanContent;
  const publishedAt = v.publishedAt ?? new Date();
  const sections: DocSection[] = [
    {
      heading: 'Approach',
      rows: [
        ['Modality', MODALITY_LABELS[c.modality] ?? c.modality],
        ['Sessions', [c.sessionFrequency, c.sessionCount && `${c.sessionCount} planned`].filter(Boolean).join(', ')],
      ],
    },
    { heading: 'What we are working on', paragraphs: c.problems },
    { heading: 'Goals', paragraphs: c.goals },
    { heading: 'Interventions', paragraphs: [c.interventions] },
  ];
  if (c.homeworkApproach) sections.push({ heading: 'Between sessions', paragraphs: [c.homeworkApproach] });
  if (c.recommendations) sections.push({ heading: 'Recommendations', paragraphs: [c.recommendations] });
  if (c.referrals.length)
    sections.push({ heading: 'Referrals', rows: c.referrals.map((r): [string, string] => [human(r.to), r.reason]) });
  if (c.reviewDate) sections.push({ heading: 'Review', paragraphs: [c.reviewDate] });
  sections.push({
    heading: 'If you need help now',
    paragraphs: CRISIS_LINES.map((x) => `${x.name}: ${x.number} (free, 24 hours)`),
  });
  return {
    model: {
      title: `Therapy plan — version ${v.versionNo}`,
      documentVersion: v.versionNo,
      date: publishedAt,
      hospital: { name: v.hospital.name, address: addressOf(v.hospital), phone: v.hospital.phone || null },
      clinician: clinicianOf(v.author),
      patient: {
        name: v.patient.fullName,
        mrn: v.patient.uniquePatientId,
        ageSex: ageSex(v.patient.dob, v.patient.gender, publishedAt),
      },
      notice: v.reasonForChange ? `Changed: ${v.reasonForChange}` : null,
      sections,
      signature: await signatureOf(db, v.author),
    },
    patientId: v.patient.id,
    hospitalId: v.hospital.id,
    createdBy: v.authorUserId,
    documentDate: publishedAt,
    listTitle: `${TITLES.TREATMENT_PLAN}, ${istDate(publishedAt)} (v${v.versionNo})`,
    filePrefix: 'Therapy-plan',
    category: 'other',
    sourceType: 'treatment_plan',
  };
}

const PREPARE: Record<DocumentKind, (db: Db, e: RenderEvent) => Promise<Prepared>> = {
  ENCOUNTER_SUMMARY: encounterSummary,
  GENERAL_RX: generalRx,
  DIET_PLAN: dietPlan,
  REHAB_PLAN: rehabPlan,
  TREATMENT_PLAN: treatmentPlan,
};

/** Renders and stores one document; returns its id (existing or new). */
export async function renderDocument(db: Db, e: RenderEvent): Promise<string> {
  const existing = await db.clinicalDocument.findFirst({
    where: { generatedKind: e.kind, sourceId: e.sourceId, sourceVersion: e.sourceVersion },
    select: { id: true },
  });
  if (existing) return existing.id;
  const prepared = await PREPARE[e.kind](db, e);
  // The hash covers what is printed (not the bytes, which carry pdfkit's object ids).
  const renderHash = createHash('sha256')
    .update(
      canonicalJSON({
        ...prepared.model,
        signature: prepared.model.signature
          ? createHash('sha256').update(prepared.model.signature).digest('hex')
          : null,
      }),
    )
    .digest('hex');
  const documentId = uuidv7();
  const pdf = await renderPdf({ ...prepared.model, documentId, hashPrefix: renderHash.slice(0, 16) });
  const file = await storeGenerated(db, {
    data: pdf,
    filename: `${prepared.filePrefix}-${documentId}.pdf`,
    patientId: prepared.patientId,
    hospitalId: prepared.hospitalId,
    createdBy: prepared.createdBy,
  });
  await db.clinicalDocument.create({
    data: {
      id: documentId,
      patientId: prepared.patientId,
      hospitalId: prepared.hospitalId,
      fileId: file.id,
      source: 'GENERATED',
      category: prepared.category,
      title: prepared.listTitle,
      documentDate: prepared.documentDate,
      createdBy: prepared.createdBy,
      generatedKind: e.kind,
      sourceType: prepared.sourceType,
      sourceId: e.sourceId,
      sourceVersion: e.sourceVersion,
      renderHash,
    },
  });
  return documentId;
}
