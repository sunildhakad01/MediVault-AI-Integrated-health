// /api/v1/prescriptions — issue (prescribers only, PRESCRIPTIONS consent, fresh
// step-up, idempotent), read, and the PDF. Tenant and patient come from the
// appointment / the doctor's active hospital, never from the request.
// Safety: allergy and interaction warnings block issue until the prescriber
// re-submits with a stated reason; the warnings, reason, actor and time are
// stored on the prescription. (The interaction source is the legacy curated
// list until the Phase 9 InteractionProvider — FINDINGS N-29.)
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { guardedRouter } from '../../platform/http/policy.ts';
import { cursorArgs, DateOnly, Id, Iso, IsoOpt, page, route } from '../../platform/http/route.ts';
import { AppError, badRequest, conflict, notFound } from '../../platform/http/errors.ts';
import { notifyUser } from '../../platform/outbox/outbox.ts';
import { toDateOnly } from '../../platform/time/zoned.ts';

const require = createRequire(import.meta.url);
const { checkPrescriptionSafety } = require('../../utils/drugSafety.util.js') as {
  checkPrescriptionSafety: (
    medicines: Array<{ name: string }>,
    allergies: string[],
    current: string[],
  ) => { warnings: Array<{ type: string; severity: string; message: string }> };
};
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

const asList = (v: unknown): string[] =>
  Array.isArray(v) ? v.map(String) : typeof v === 'string' && v.trim() ? v.split(',').map((s) => s.trim()) : [];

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
      .min(10, 'Give the clinical reason for proceeding (at least 10 characters)')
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
      select: { id: true, userId: true, healthInfo: true },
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

    const health = (patient.healthInfo ?? {}) as Record<string, unknown>;
    const { warnings } = checkPrescriptionSafety(
      body.medicines,
      asList(health.allergies),
      asList(health.currentMedications),
    );
    if (warnings.length && !body.overrideReason)
      throw new AppError(409, 'SAFETY_WARNINGS', 'Review the safety warnings; to proceed, give your clinical reason', {
        warnings,
      });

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
          safetyOverride: warnings.length
            ? { warnings, reason: body.overrideReason, by: actor?.userId, at: new Date().toISOString() }
            : undefined,
        },
        select,
      })
      .catch((err: unknown) => {
        // F-BE-3: one prescription per appointment.
        if ((err as { code?: string }).code === 'P2002')
          throw conflict('ALREADY_PRESCRIBED', 'This appointment already has a prescription');
        throw err;
      });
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
      where: { patientId: actor?.patientId as string, deletedAt: null },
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
      where: { doctorId: params.doctorId, deletedAt: null },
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
  handler: async ({ db, params }) => {
    const row = await db.prescription.findFirst({ where: { id: params.id, deletedAt: null }, select });
    if (!row) throw notFound('Prescription');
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
    const prescription = await db.prescription.findFirst({ where: { id: params.id, deletedAt: null } });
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
