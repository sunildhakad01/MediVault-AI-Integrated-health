// /api/v1/prescriptions — issue (prescribers only, PRESCRIPTIONS consent, fresh
// step-up, idempotent), read, and the PDF. Tenant and patient come from the
// appointment / the doctor's active hospital, never from the request.
// Safety: the five gates of the prescription engine (engine.ts, brief §7.0.9) run
// on every issue; blocked findings stop it, hard stops and major findings need a
// stated reason (persisted per finding in prescription_overrides, B-20). Drafts
// (structured items, from an encounter) are visible only to their prescriber.
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { z } from 'zod';
import type { Prisma, PrismaClient } from '@prisma/client';
import { guardedRouter } from '../../platform/http/policy.ts';
import { cursorArgs, DateOnly, Id, Iso, IsoOpt, page, route } from '../../platform/http/route.ts';
import { AppError, badRequest, conflict, notFound } from '../../platform/http/errors.ts';
import { notifyUser } from '../../platform/outbox/outbox.ts';
import {
  CheckOut,
  checkItems,
  legacyView,
  persistIssue,
  registrationSnapshot,
  requireOverrides,
  RxItemBody,
  type RxItemInput,
} from './engine.ts';
import { AllergyReviewBody, AllergyReviewOut, recordAllergyReview } from '../encounters/allergies.ts';
import { queueRender } from '../documents/render.ts';
import type { ActorContext } from '../../platform/authz/engine.ts';
import { toDateOnly } from '../../platform/time/zoned.ts';
import { adviceOf, isotretinoinFacts } from '@medivault/clinical-core/derm';
import { procedureText, type ProcedureRecord } from '@medivault/clinical-core/dental';

const require = createRequire(import.meta.url);
const { generatePrescriptionPDF } = require('../../services/pdf.service.js') as {
  generatePrescriptionPDF: (args: Record<string, unknown>) => Promise<Buffer>;
};

export const prescriptionsRouter = guardedRouter('backend/src/modules/prescriptions/routes.ts');

const Medicine = z.strictObject({
  name: z.string().trim().min(1).max(200),
  dose: z.string().trim().max(100).optional(),
  frequency: z.string().trim().max(100).optional(),
  duration: z.string().trim().max(100).optional(),
  instructions: z.string().trim().max(500).optional(),
});

const Prescription = z.object({
  id: z.string(),
  status: z.enum(['DRAFT', 'ISSUED', 'CANCELLED']),
  encounterId: z.string().nullable(),
  issuedAt: IsoOpt,
  patientId: z.string(),
  doctorId: z.string(),
  doctorName: z.string(),
  hospitalId: z.string(),
  appointmentId: z.string().nullable(),
  medicines: z.array(z.record(z.string(), z.unknown())),
  specialInstructions: z.string().nullable(),
  followUpDate: z.string().nullable(),
  handwritten: z.boolean(),
  safetyOverride: z.unknown().nullable(),
  createdAt: Iso,
  updatedAt: IsoOpt,
});
const select = {
  id: true,
  status: true,
  encounterId: true,
  issuedAt: true,
  patientId: true,
  doctorId: true,
  doctor: { select: { fullName: true } },
  hospitalId: true,
  appointmentId: true,
  medicines: true,
  specialInstructions: true,
  followUpDate: true,
  handwrittenCid: true,
  safetyOverride: true,
  createdAt: true,
  updatedAt: true,
} as const satisfies Prisma.PrescriptionSelect;
type Row = Prisma.PrescriptionGetPayload<{ select: typeof select }>;
const view = ({ doctor, handwrittenCid, followUpDate, medicines, ...r }: Row) => ({
  ...r,
  doctorName: doctor.fullName,
  medicines: Array.isArray(medicines) ? (medicines as Array<Record<string, unknown>>) : [],
  followUpDate: followUpDate ? followUpDate.toISOString().slice(0, 10) : null,
  handwritten: !!handwrittenCid,
});

route(prescriptionsRouter, {
  method: 'POST',
  path: '/',
  summary: 'Issue a prescription (prescribers only; consent; step-up; safety warnings need a stated override)',
  action: 'prescription.issue',
  resource: ['patient', 'body.patientId'],
  stepUp: true,
  idempotent: true,
  body: z.strictObject({
    patientId: Id.describe('Patient id or MediVault id (MV-…)'),
    appointmentId: Id.optional(),
    medicines: z.array(Medicine).max(30).default([]),
    specialInstructions: z.string().trim().max(4000).optional(),
    followUpDate: DateOnly.optional(),
    handwrittenImage: z.string().max(7_000_000).optional(),
    overrideReason: z
      .string()
      .trim()
      .min(15, 'Give the clinical reason for proceeding (at least 15 characters)')
      .max(1000)
      .optional(),
  }),
  response: Prescription,
  handler: async ({ db, actor, resource, body }) => {
    if (body.handwrittenImage)
      throw new AppError(
        503,
        'HANDWRITTEN_UNAVAILABLE',
        'Handwritten prescriptions are unavailable until the encrypted file store is in place. Please use typed mode.',
      );
    if (!body.medicines.length) throw badRequest('Add at least one medicine');
    const doctor = await db.doctor.findUnique({
      where: { id: actor?.doctorId as string },
      select: { id: true, fullName: true, status: true },
    });
    if (!doctor || doctor.status !== 'approved')
      throw new AppError(403, 'DOCTOR_NOT_APPROVED', 'Your profile must be approved to prescribe');
    const patient = await db.patient.findUniqueOrThrow({
      where: { id: resource?.patientId as string },
      select: { id: true, userId: true },
    });

    let hospitalId = actor?.activeHospitalId ?? null;
    if (body.appointmentId) {
      const appt = await db.appointment.findUnique({
        where: { id: body.appointmentId },
        select: { doctorId: true, patientId: true, hospitalId: true },
      });
      if (!appt || appt.doctorId !== doctor.id || appt.patientId !== patient.id)
        throw notFound('Appointment for this doctor and patient');
      hospitalId = appt.hospitalId;
    }
    if (!hospitalId) throw conflict('HOSPITAL_NOT_SELECTED', 'Select your hospital first');

    // The typed drawer's free-text medicines become unstructured items; the gates run on them.
    const items: RxItemInput[] = body.medicines.map((m) => ({
      drugText: m.name,
      prn: false,
      instructions:
        [m.dose, m.frequency, m.duration, m.instructions].filter(Boolean).join(' · ').slice(0, 500) || undefined,
    }));
    const report = await checkItems(db, { patientId: patient.id, items });
    const reasons = body.overrideReason
      ? Object.fromEntries(report.findings.map((f) => [f.id, body.overrideReason as string]))
      : {};
    let overrides: ReturnType<typeof requireOverrides>;
    try {
      overrides = requireOverrides(report, reasons, !!actor?.stepUpFresh);
    } catch (err) {
      if (!(err instanceof AppError) || err.code !== 'OVERRIDE_REQUIRED') throw err;
      const findings = report.findings.filter((f) => f.severity !== 'minor');
      throw new AppError(409, 'SAFETY_WARNINGS', 'Review the safety warnings; to proceed, give your clinical reason', {
        warnings: findings.map((f) => ({ type: f.gate.toLowerCase(), severity: f.severity, message: f.message })),
        findings,
      });
    }

    const followUpDate = body.followUpDate ? toDateOnly(body.followUpDate) : null;
    if (body.followUpDate && !followUpDate) throw badRequest('followUpDate must be a real calendar date');
    const created = await db.prescription
      .create({
        data: {
          id: `RX-${randomUUID().slice(0, 8).toUpperCase()}`,
          appointmentId: body.appointmentId ?? null,
          patientId: patient.id,
          doctorId: doctor.id,
          hospitalId,
          medicines: body.medicines,
          specialInstructions: body.specialInstructions || null,
          followUpDate,
          status: 'ISSUED',
          issuedAt: new Date(),
          registrationSnapshot: await registrationSnapshot(db, doctor.id, hospitalId),
        },
        select,
      })
      .catch((err: unknown) => {
        // F-BE-3: one prescription per appointment.
        if ((err as { code?: string }).code === 'P2002')
          throw conflict('ALREADY_PRESCRIBED', 'This appointment already has a prescription');
        throw err;
      });
    await persistIssue(db, created.id, items, overrides, actor?.userId as string);
    await queueRender(db, { kind: 'GENERAL_RX', sourceId: created.id, sourceVersion: 1 }, hospitalId);
    if (patient.userId) {
      await notifyUser(
        db,
        {
          userId: patient.userId,
          type: 'prescription',
          title: 'New prescription',
          message: `Dr. ${doctor.fullName} issued prescription ${created.id} with ${body.medicines.length} medicine(s).`,
          metadata: { prescriptionId: created.id },
          sms: true,
        },
        hospitalId,
      );
    }
    return view(created);
  },
});

route(prescriptionsRouter, {
  method: 'GET',
  path: '/mine',
  summary: 'My prescriptions (the patient)',
  action: 'self.read',
  resource: 'self',
  paginated: true,
  response: z.array(Prescription),
  handler: async ({ db, actor, page: p }) => {
    const rows = await db.prescription.findMany({
      where: { patientId: actor?.patientId as string, status: 'ISSUED', deletedAt: null },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select,
      ...cursorArgs(p),
    });
    return page(rows.map(view), p.take);
  },
});

route(prescriptionsRouter, {
  method: 'GET',
  path: '/doctor/:doctorId',
  summary: 'Prescriptions the doctor has issued (their own only)',
  action: 'clinician.records',
  resource: ['doctor', 'params.doctorId'],
  params: z.strictObject({ doctorId: Id }),
  paginated: true,
  rateLimit: 'search',
  response: z.array(Prescription),
  handler: async ({ db, params, page: p }) => {
    const rows = await db.prescription.findMany({
      where: { doctorId: params.doctorId, status: 'ISSUED', deletedAt: null },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select,
      ...cursorArgs(p),
    });
    return page(rows.map(view), p.take);
  },
});

route(prescriptionsRouter, {
  method: 'GET',
  path: '/:id',
  summary: 'One prescription (the patient, or a clinician with PRESCRIPTIONS consent)',
  action: 'prescription.read',
  resource: ['prescription', 'params.id'],
  params: z.strictObject({ id: Id }),
  response: Prescription,
  handler: async ({ db, actor, params }) => {
    const row = await db.prescription.findFirst({ where: { id: params.id, deletedAt: null }, select });
    // A draft or cancelled draft is the prescriber's working copy, not part of the record.
    if (!row || (row.status !== 'ISSUED' && row.doctorId !== actor?.doctorId)) throw notFound('Prescription');
    return view(row);
  },
});

route(prescriptionsRouter, {
  method: 'GET',
  path: '/:id/pdf',
  summary: 'The prescription as a PDF',
  action: 'prescription.read',
  resource: ['prescription', 'params.id'],
  params: z.strictObject({ id: Id }),
  rateLimit: 'export',
  raw: true,
  response: z.unknown(),
  handler: async ({ db, res, params }) => {
    const prescription = await db.prescription.findFirst({
      where: { id: params.id, status: 'ISSUED', deletedAt: null },
    });
    if (!prescription) throw notFound('Prescription');
    const [doctor, patient] = await Promise.all([
      db.doctor.findUnique({
        where: { id: prescription.doctorId },
        select: { fullName: true, medicalCouncilRegNo: true, specialization: true, digitalSignatureUrl: true },
      }),
      db.patient.findUnique({ where: { id: prescription.patientId }, select: { fullName: true } }),
    ]);
    const pdf = await generatePrescriptionPDF({
      prescription,
      doctorName: doctor?.fullName ?? '—',
      doctorRegNo: doctor?.medicalCouncilRegNo ?? '—',
      doctorSpecialization: doctor?.specialization ?? '—',
      patientName: patient?.fullName ?? null,
      signatureDataUrl: doctor?.digitalSignatureUrl ?? null,
    });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="Prescription-${prescription.id}.pdf"`);
    res.setHeader('Content-Length', pdf.length);
    res.end(pdf);
  },
});

// ── structured prescriptions from an encounter (brief §7.0.9) ────────────────
// draft (structured items) → check (five gates) → issue (step-up; blocked findings stop it,
// hard stops and major findings need a reason each, persisted) or cancel.

const DraftOut = z.object({
  id: z.string(),
  encounterId: z.string().nullable(),
  patientId: z.string(),
  status: z.enum(['DRAFT', 'ISSUED', 'CANCELLED']),
  /** GENERAL | DERMATOLOGY — the layout it prints with (from the encounter's workspace). */
  template: z.enum(['GENERAL', 'DERMATOLOGY', 'DENTAL']),
  /** What the template prints besides the items, snapshotted at issue. */
  templateData: z.record(z.string(), z.unknown()).nullable(),
  items: z.array(RxItemBody),
  specialInstructions: z.string().nullable(),
  issuedAt: IsoOpt,
  version: z.number().int(),
  overrides: z.array(
    z.object({
      gate: z.string(),
      rule: z.string(),
      severity: z.string(),
      message: z.string(),
      reason: z.string(),
      createdAt: Iso,
    }),
  ),
});
const draftSelect = {
  id: true,
  encounterId: true,
  patientId: true,
  doctorId: true,
  hospitalId: true,
  status: true,
  template: true,
  templateData: true,
  medicines: true,
  specialInstructions: true,
  issuedAt: true,
  version: true,
  overrides: {
    orderBy: { createdAt: 'asc' },
    select: { gate: true, rule: true, severity: true, message: true, reason: true, createdAt: true },
  },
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
} as const satisfies Prisma.PrescriptionSelect;
type DraftRow = Prisma.PrescriptionGetPayload<{ select: typeof draftSelect }>;

const stripNulls = (o: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined));

/** Draft items live in `medicines` until issue; issued items are the immutable rows. */
function itemsOf(r: DraftRow): RxItemInput[] {
  if (r.status === 'ISSUED' && r.items.length)
    return r.items.map((it) =>
      RxItemBody.parse(
        stripNulls({
          ...it,
          dose: it.dose === null ? null : Number(it.dose),
          intervalHours: it.intervalHours === null ? null : Number(it.intervalHours),
        }),
      ),
    );
  const parsed = z.array(RxItemBody).safeParse(r.medicines);
  return parsed.success ? parsed.data : [];
}
const draftView = (r: DraftRow) => ({
  id: r.id,
  encounterId: r.encounterId,
  patientId: r.patientId,
  status: r.status,
  template: r.template as 'GENERAL' | 'DERMATOLOGY' | 'DENTAL',
  templateData: (r.templateData ?? null) as Record<string, unknown> | null,
  items: itemsOf(r),
  specialInstructions: r.specialInstructions,
  issuedAt: r.issuedAt,
  version: r.version,
  overrides: r.overrides,
});

/** The prescriber's own draft, else "not found". */
async function loadDraft(db: PrismaClient, id: string, actor: ActorContext | null) {
  const r = await db.prescription.findFirst({ where: { id, deletedAt: null }, select: draftSelect });
  if (!r || r.doctorId !== actor?.doctorId) throw notFound('Prescription');
  return r;
}

/**
 * Facts from the encounter's working copy: a weight typed there (fresher than any signed one)
 * and, for isotretinoin, reproductive potential, pregnancy status and reviewed baseline tests.
 */
async function encounterFacts(db: PrismaClient, encounterId: string | null) {
  if (!encounterId) return {};
  const e = await db.encounter.findUnique({ where: { id: encounterId }, select: { draft: true } });
  const values = (e?.draft ?? {}) as Record<string, unknown>;
  const w = values['vitals.weight'];
  return { ...(typeof w === 'number' && { draftWeightKg: w }), isotretinoin: isotretinoinFacts(values) };
}

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
/** What a Dermatology Rx prints besides the items (§7.2), from the encounter at issue. */
async function dermTemplateData(db: PrismaClient, encounterId: string | null) {
  const e = encounterId ? await db.encounter.findUnique({ where: { id: encounterId }, select: { draft: true } }) : null;
  const v = (e?.draft ?? {}) as Record<string, unknown>;
  const diagnoses = (Array.isArray(v['core.diagnoses']) ? v['core.diagnoses'] : []) as Array<Record<string, unknown>>;
  const fu = (v['core.followUp'] ?? null) as { dueDate?: string; purpose?: string } | null;
  return {
    diagnoses: diagnoses.map((d) => ({
      rank: String(d.rank ?? ''),
      display: String(d.display ?? d.freeText ?? ''),
      icd10Code: (d.icd10Code as string | undefined) ?? null,
    })),
    advice: adviceOf(v),
    followUp: {
      dueDate: fu?.dueDate ?? null,
      purpose: str(fu?.purpose),
      scores: Array.isArray(v['derm.followUpScores']) ? (v['derm.followUpScores'] as string[]) : [],
      photographs: v['derm.followUpPhotos'] === true,
      investigations: str(v['derm.followUpInvestigations']),
    },
  };
}

/** What a Dental Rx prints besides the medicines (§7.3), from the encounter at issue. */
async function dentalTemplateData(db: PrismaClient, encounterId: string | null) {
  const e = encounterId
    ? await db.encounter.findUnique({
        where: { id: encounterId },
        select: {
          draft: true,
          dentalProcedures: { where: { voidedAt: null }, select: { type: true, teeth: true, surfaces: true } },
        },
      })
    : null;
  const v = (e?.draft ?? {}) as Record<string, unknown>;
  const diagnoses = (Array.isArray(v['core.diagnoses']) ? v['core.diagnoses'] : []) as Array<Record<string, unknown>>;
  const complaintTeeth = (Array.isArray(v['dental.complaintTeeth']) ? v['dental.complaintTeeth'] : []) as Array<{
    tooth?: string;
  }>;
  const procs = e?.dentalProcedures ?? [];
  const teeth = [
    ...new Set([
      ...complaintTeeth.map((t) => Number(t.tooth)).filter(Number.isInteger),
      ...procs.flatMap((p) => p.teeth),
    ]),
  ].sort((a, b) => a - b);
  const fu = (v['core.followUp'] ?? null) as { dueDate?: string } | null;
  return {
    diagnoses: diagnoses.map((d) => ({
      rank: String(d.rank ?? ''),
      display: String(d.display ?? d.freeText ?? ''),
      icd10Code: (d.icd10Code as string | undefined) ?? null,
    })),
    teeth,
    procedures: procs.map((p) =>
      procedureText({
        type: p.type as ProcedureRecord['type'],
        teeth: p.teeth,
        surfaces: p.surfaces as ProcedureRecord['surfaces'],
      }),
    ),
    postOp: str(v['dental.postOp']),
    diet: str(v['dental.diet']),
    oralHygiene: str(v['dental.oralHygiene']),
    reviewDate: fu?.dueDate ?? null,
  };
}

/** A Dermatology Rx: every item is topical or systemic, and every topical says where it goes. */
function dermItemProblems(items: readonly RxItemInput[]): string[] {
  const p: string[] = [];
  for (const [i, it] of items.entries()) {
    if (!it.category) p.push(`Medicine ${i + 1}: say whether it is topical or systemic`);
    else if (it.category === 'TOPICAL' && !it.applicationSites?.length)
      p.push(`Medicine ${i + 1}: pick where it is applied on the body map`);
  }
  return p;
}

const Items = z.array(RxItemBody).min(1, 'Add at least one medicine').max(30);

route(prescriptionsRouter, {
  method: 'GET',
  path: '/encounter/:encounterId',
  summary: "An encounter's prescriptions (issued ones; drafts too for their prescriber)",
  action: 'prescription.read',
  resource: ['encounter', 'params.encounterId'],
  params: z.strictObject({ encounterId: z.uuid() }),
  response: z.array(DraftOut),
  handler: async ({ db, actor, params }) => {
    const rows = await db.prescription.findMany({
      where: {
        encounterId: params.encounterId,
        deletedAt: null,
        OR: [
          { status: 'ISSUED' },
          ...(actor?.doctorId ? [{ doctorId: actor.doctorId, status: 'DRAFT' as const }] : []),
        ],
      },
      orderBy: { createdAt: 'asc' },
      select: draftSelect,
    });
    return rows.map(draftView);
  },
});

route(prescriptionsRouter, {
  method: 'POST',
  path: '/drafts',
  summary: 'Start a structured prescription in my encounter (returns the safety check)',
  action: 'prescription.issue',
  resource: ['encounter', 'body.encounterId'],
  body: z.strictObject({
    encounterId: z.uuid(),
    items: Items,
    specialInstructions: z.string().trim().max(4000).optional(),
  }),
  response: z.object({ prescription: DraftOut, check: CheckOut }),
  handler: async ({ db, actor, body }) => {
    const e = await db.encounter.findUniqueOrThrow({
      where: { id: body.encounterId },
      select: { id: true, clinicianId: true, patientId: true, hospitalId: true, workspace: true },
    });
    if (e.clinicianId !== actor?.doctorId) throw notFound('Encounter');
    const open = await db.prescription.findFirst({
      where: { encounterId: e.id, status: 'DRAFT' },
      select: { id: true },
    });
    if (open)
      throw conflict('DRAFT_EXISTS', 'This encounter already has a draft prescription', { prescriptionId: open.id });
    const created = await db.prescription.create({
      data: {
        id: `RX-${randomUUID().slice(0, 8).toUpperCase()}`,
        encounterId: e.id,
        patientId: e.patientId,
        doctorId: actor.doctorId,
        hospitalId: e.hospitalId,
        status: 'DRAFT',
        template: e.workspace === 'DERMATOLOGY' ? 'DERMATOLOGY' : e.workspace === 'DENTISTRY' ? 'DENTAL' : 'GENERAL',
        medicines: body.items as Prisma.InputJsonValue,
        specialInstructions: body.specialInstructions ?? null,
      },
      select: draftSelect,
    });
    const check = await checkItems(db, {
      patientId: e.patientId,
      items: body.items,
      ...(await encounterFacts(db, e.id)),
      prescriptionId: created.id,
    });
    return { prescription: draftView(created), check };
  },
});

route(prescriptionsRouter, {
  method: 'PUT',
  path: '/:id/draft',
  summary: 'Edit my draft prescription (optimistic version; returns the safety check)',
  action: 'prescription.issue',
  resource: ['prescription', 'params.id'],
  params: z.strictObject({ id: Id }),
  body: z.strictObject({
    version: z.number().int().min(1),
    items: Items,
    specialInstructions: z.string().trim().max(4000).nullable().optional(),
  }),
  response: z.object({ prescription: DraftOut, check: CheckOut }),
  handler: async ({ db, actor, params, body }) => {
    const r = await loadDraft(db, params.id, actor);
    if (r.status !== 'DRAFT') throw conflict('NOT_A_DRAFT', `This prescription is ${r.status.toLowerCase()}`);
    const { count } = await db.prescription.updateMany({
      where: { id: r.id, version: body.version, status: 'DRAFT' },
      data: {
        medicines: body.items as Prisma.InputJsonValue,
        ...(body.specialInstructions !== undefined && { specialInstructions: body.specialInstructions }),
        version: { increment: 1 },
      },
    });
    if (!count) throw conflict('VERSION_CONFLICT', 'This prescription changed in another window. Reload to continue.');
    const check = await checkItems(db, {
      patientId: r.patientId,
      items: body.items,
      ...(await encounterFacts(db, r.encounterId)),
      prescriptionId: r.id,
    });
    return { prescription: draftView(await loadDraft(db, r.id, actor)), check };
  },
});

route(prescriptionsRouter, {
  method: 'GET',
  path: '/:id/check',
  summary: 'Run the safety gates on my draft prescription now',
  action: 'prescription.issue',
  resource: ['prescription', 'params.id'],
  params: z.strictObject({ id: Id }),
  response: CheckOut,
  handler: async ({ db, actor, params }) => {
    const r = await loadDraft(db, params.id, actor);
    return checkItems(db, {
      patientId: r.patientId,
      items: itemsOf(r),
      ...(await encounterFacts(db, r.encounterId)),
      prescriptionId: r.id,
    });
  },
});

route(prescriptionsRouter, {
  method: 'POST',
  path: '/:id/issue',
  summary: 'Issue my draft prescription (step-up; each hard stop / major finding needs a reason of 15+ characters)',
  action: 'prescription.issue',
  resource: ['prescription', 'params.id'],
  stepUp: true,
  idempotent: true,
  params: z.strictObject({ id: Id }),
  body: z.strictObject({
    version: z.number().int().min(1),
    overrides: z.record(z.string().max(300), z.string().trim().max(1000)).default({}),
  }),
  status: 200,
  response: DraftOut,
  handler: async ({ db, actor, params, body }) => {
    const r = await loadDraft(db, params.id, actor);
    if (r.status !== 'DRAFT') throw conflict('NOT_A_DRAFT', `This prescription is ${r.status.toLowerCase()}`);
    if (r.version !== body.version)
      throw conflict('VERSION_CONFLICT', 'This prescription changed in another window. Reload to continue.');
    const items = itemsOf(r);
    if (!items.length) throw badRequest('Add at least one medicine');
    const derm = r.template === 'DERMATOLOGY';
    const incomplete = derm ? dermItemProblems(items) : [];
    if (incomplete.length) throw new AppError(422, 'RX_INCOMPLETE', incomplete[0] as string, { problems: incomplete });
    const report = await checkItems(db, {
      patientId: r.patientId,
      items,
      ...(await encounterFacts(db, r.encounterId)),
      prescriptionId: r.id,
    });
    const overrides = requireOverrides(report, body.overrides, !!actor?.stepUpFresh);
    const { count } = await db.prescription.updateMany({
      where: { id: r.id, version: body.version, status: 'DRAFT' },
      data: {
        status: 'ISSUED',
        issuedAt: new Date(),
        medicines: legacyView(items) as Prisma.InputJsonValue,
        registrationSnapshot: await registrationSnapshot(db, r.doctorId, r.hospitalId),
        ...(derm && {
          templateData: (await dermTemplateData(db, r.encounterId)) as unknown as Prisma.InputJsonValue,
        }),
        ...(r.template === 'DENTAL' && {
          templateData: (await dentalTemplateData(db, r.encounterId)) as unknown as Prisma.InputJsonValue,
        }),
        version: { increment: 1 },
      },
    });
    if (!count) throw conflict('VERSION_CONFLICT', 'This prescription changed in another window. Reload to continue.');
    await persistIssue(db, r.id, items, overrides, actor?.userId as string);
    await queueRender(db, { kind: 'GENERAL_RX', sourceId: r.id, sourceVersion: body.version + 1 }, r.hospitalId);
    const patient = await db.patient.findUniqueOrThrow({ where: { id: r.patientId }, select: { userId: true } });
    if (patient.userId)
      await notifyUser(
        db,
        {
          userId: patient.userId,
          type: 'prescription',
          title: 'New prescription',
          message: `A new prescription (${r.id}) with ${items.length} medicine(s) has been issued to you.`,
          metadata: { prescriptionId: r.id },
          sms: true,
        },
        r.hospitalId,
      );
    return draftView(await loadDraft(db, r.id, actor));
  },
});

route(prescriptionsRouter, {
  method: 'POST',
  path: '/:id/cancel',
  summary: 'Discard my draft prescription (kept as CANCELLED; issued prescriptions are not cancelled here)',
  action: 'prescription.issue',
  resource: ['prescription', 'params.id'],
  params: z.strictObject({ id: Id }),
  body: z.strictObject({ version: z.number().int().min(1) }),
  status: 200,
  response: DraftOut,
  handler: async ({ db, actor, params, body }) => {
    const r = await loadDraft(db, params.id, actor);
    const { count } = await db.prescription.updateMany({
      where: { id: r.id, version: body.version, status: 'DRAFT' },
      data: { status: 'CANCELLED', version: { increment: 1 } },
    });
    if (!count) throw conflict('NOT_A_DRAFT', 'Only an unchanged draft can be discarded — reload to continue');
    return draftView(await loadDraft(db, r.id, actor));
  },
});

route(prescriptionsRouter, {
  method: 'POST',
  path: '/allergy-review',
  summary: "Review a patient's allergies before prescribing outside an encounter (prescribers; consent)",
  action: 'prescription.issue',
  resource: ['patient', 'body.patientId'],
  body: AllergyReviewBody.extend({ patientId: Id }),
  status: 200,
  response: AllergyReviewOut,
  handler: async ({ db, actor, resource, body }) => {
    if (!actor?.activeHospitalId) throw conflict('HOSPITAL_NOT_SELECTED', 'Select your hospital first');
    const review = { outcome: body.outcome, add: body.add, inactivate: body.inactivate };
    return recordAllergyReview(
      db,
      {
        patientId: resource?.patientId as string,
        hospitalId: actor.activeHospitalId,
        encounterId: null,
        userId: actor.userId,
      },
      review,
    );
  },
});
