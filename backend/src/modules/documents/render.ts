// Generated clinical documents (brief §6 Phase 9 "Documents"). The API queues a render when
// an encounter version is signed or a prescription is issued (outbox, same transaction); the
// worker renders the PDF, stores it encrypted and records it as a GENERATED clinical document
// naming its kind, source and source version. Rendering the same source version again is a
// no-op, so a redelivered event never makes a second document.
import { createHash } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import { formById } from '@medivault/clinical-core/forms';
import { age } from '@medivault/clinical-core/calc';
import type { DiagnosisEntry, FollowUpEntry } from '@medivault/clinical-core/fields';
import { canonicalJSON } from '../../platform/audit/chain.ts';
import { uuidv7 } from '../../platform/http/errors.ts';
import { enqueue } from '../../platform/outbox/outbox.ts';
import { storeGenerated } from '../../platform/files/store.ts';
import { versionValues } from '../encounters/content.ts';
import { istDate, renderPdf, type DocModel, type DocSection } from './pdf.ts';

type Db = PrismaClient | Prisma.TransactionClient;

export type DocumentKind = 'ENCOUNTER_SUMMARY' | 'GENERAL_RX';
export interface RenderEvent {
  kind: DocumentKind;
  sourceId: string;
  sourceVersion: number;
}

const TITLES: Record<DocumentKind, string> = { ENCOUNTER_SUMMARY: 'Encounter summary', GENERAL_RX: 'Prescription' };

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
      sections: { select: { content: true } },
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
  const values = versionValues(form, {
    sections: v.sections,
    diagnoses: v.diagnoses as Array<DiagnosisEntry & { position: number }>,
    observations: v.observations.filter((o) => o.provenance !== 'P2_COMPUTED'),
    followUp: fu,
  });
  const text = (id: string) => (typeof values[id] === 'string' ? (values[id] as string) : null);
  const sections: DocSection[] = [];
  const complaint = text('core.complaint');
  const days = values['core.complaint.durationDays'];
  if (complaint)
    sections.push({
      heading: 'Chief complaint',
      paragraphs: [`${complaint}${typeof days === 'number' ? ` (for ${days} day${days === 1 ? '' : 's'})` : ''}`],
    });
  const vitals = v.observations.map(
    (o) =>
      [
        o.display + (o.provenance === 'P2_COMPUTED' ? ' (computed)' : ''),
        `${Number(o.valueNumeric)}${o.unit ? ` ${o.unit.replace(/[[\]{}]/g, '')}` : ''}`,
      ] as [string, string],
  );
  if (vitals.length) sections.push({ heading: 'Vitals', rows: vitals });
  const impression = text('core.impression');
  if (impression) sections.push({ heading: 'Clinical impression', paragraphs: [impression] });
  const dx = [...v.diagnoses].sort((a, b) => a.position - b.position);
  if (dx.length)
    sections.push({
      heading: 'Diagnosis',
      table: {
        columns: ['Rank', 'Diagnosis', 'Code', 'Certainty'],
        widths: [0.16, 0.5, 0.18, 0.16],
        rows: dx.map((d) => [
          d.rank.charAt(0) + d.rank.slice(1).toLowerCase(),
          [d.display, d.freeText].filter(Boolean).join(' — '),
          [d.icd10Code && `ICD-10 ${d.icd10Code}`, d.snomedCode && `SNOMED ${d.snomedCode}`]
            .filter(Boolean)
            .join(', ') || `Uncoded: ${d.uncodedReason ?? ''}`,
          d.certainty.charAt(0) + d.certainty.slice(1).toLowerCase(),
        ]),
      },
    });
  const plan = text('core.plan');
  if (plan) sections.push({ heading: 'Plan', paragraphs: [plan] });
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
      signature: signatureBytes(enc.clinician.digitalSignatureUrl),
    },
    patientId: enc.patient.id,
    hospitalId: enc.hospital.id,
    createdBy: v.signedBy,
    documentDate: v.signedAt,
  };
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
        },
      },
      medicines: true,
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
  const rows = rx.items.length
    ? rx.items.map((it, i) => [
        String(i + 1),
        [it.drugText, it.strength, it.form, it.route].filter(Boolean).join(' '),
        it.dose !== null ? `${Number(it.dose)}${it.doseUnit ? ` ${it.doseUnit}` : ''}` : '',
        it.timesPerDay
          ? `${it.timesPerDay}× daily`
          : it.intervalHours
            ? `every ${Number(it.intervalHours)} h`
            : it.prn
              ? 'when needed'
              : '',
        it.durationDays ? `${it.durationDays} d` : '',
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
      signature: signatureBytes(rx.doctor.digitalSignatureUrl),
    },
    patientId: rx.patient.id,
    hospitalId: rx.hospital.id,
    createdBy: rx.doctor.userId ?? 'system',
    documentDate: issuedAt,
  };
}

/** Renders and stores one document; returns its id (existing or new). */
export async function renderDocument(db: Db, e: RenderEvent): Promise<string> {
  const existing = await db.clinicalDocument.findFirst({
    where: { generatedKind: e.kind, sourceId: e.sourceId, sourceVersion: e.sourceVersion },
    select: { id: true },
  });
  if (existing) return existing.id;
  const prepared = e.kind === 'ENCOUNTER_SUMMARY' ? await encounterSummary(db, e) : await generalRx(db, e);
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
    filename: `${e.kind === 'GENERAL_RX' ? 'Prescription' : 'Encounter-summary'}-${documentId}.pdf`,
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
      category: e.kind === 'GENERAL_RX' ? 'prescription' : 'other',
      // Dated, so a patient's list tells encounters apart.
      title:
        e.kind === 'GENERAL_RX'
          ? prepared.model.title
          : `${TITLES.ENCOUNTER_SUMMARY}, ${istDate(prepared.documentDate)} (v${e.sourceVersion})`,
      documentDate: prepared.documentDate,
      createdBy: prepared.createdBy,
      generatedKind: e.kind,
      sourceType: e.kind === 'GENERAL_RX' ? 'prescription' : 'encounter',
      sourceId: e.sourceId,
      sourceVersion: e.sourceVersion,
      renderHash,
    },
  });
  return documentId;
}
