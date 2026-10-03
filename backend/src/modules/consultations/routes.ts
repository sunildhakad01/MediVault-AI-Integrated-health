// /api/v1/consultations/:appointmentId — the consultation note (encounter draft)
// of one appointment. Reads follow consent / break-glass (encounter.read, ENCOUNTERS);
// only the appointment's own doctor writes, with optimistic concurrency on
// `version`. Coded diagnoses, signing and amendments arrive with the Phase 9
// encounter model; this stores the clinician's free text only.
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { guardedRouter } from '../../platform/http/policy.ts';
import { DateOnly, Id, Iso, route } from '../../platform/http/route.ts';
import { badRequest, conflict, forbidden, notFound } from '../../platform/http/errors.ts';
import { toDateOnly } from '../../platform/time/zoned.ts';

export const consultationsRouter = guardedRouter('backend/src/modules/consultations/routes.ts');

const Params = z.strictObject({ appointmentId: Id });
const resource: ['appointment', string] = ['appointment', 'params.appointmentId'];

const Note = z.object({
  id: z.string(),
  chiefComplaint: z.string().nullable(),
  examinationFindings: z.string().nullable(),
  diagnosis: z.string().nullable(),
  treatmentPlan: z.string().nullable(),
  followUpDate: z.string().nullable(),
  referral: z.string().nullable(),
  version: z.number().int(),
  updatedAt: Iso,
});
const noteSelect = {
  id: true,
  chiefComplaint: true,
  examinationFindings: true,
  diagnosis: true,
  treatmentPlan: true,
  followUpDate: true,
  referral: true,
  version: true,
  updatedAt: true,
} as const satisfies Prisma.ConsultationNoteSelect;
type NoteRow = Prisma.ConsultationNoteGetPayload<{ select: typeof noteSelect }>;
const noteView = (n: NoteRow) => ({
  ...n,
  followUpDate: n.followUpDate ? n.followUpDate.toISOString().slice(0, 10) : null,
});

/** The appointment, checked to be the acting doctor's own and still open for notes. */
async function ownAppointment(db: Prisma.TransactionClient, appointmentId: string, doctorId: string | null) {
  const appt = await db.appointment.findUnique({
    where: { id: appointmentId },
    select: { id: true, patientId: true, doctorId: true, hospitalId: true, status: true },
  });
  if (!appt) throw notFound('Appointment');
  if (!doctorId || appt.doctorId !== doctorId)
    throw forbidden('NOT_YOUR_APPOINTMENT', 'Only the appointment’s doctor can write its note');
  if (appt.status === 'cancelled' || appt.status === 'no_show')
    throw conflict('APPOINTMENT_CLOSED', `The appointment is ${appt.status}`);
  return appt;
}

route(consultationsRouter, {
  method: 'GET',
  path: '/:appointmentId',
  summary: 'The appointment, patient summary and consultation note (pre-consult view)',
  action: 'encounter.read',
  resource,
  params: Params,
  response: z.object({
    appointment: z.object({
      id: z.string(),
      startsAt: Iso,
      status: z.string(),
      reason: z.string().nullable(),
      consultationType: z.string(),
    }),
    patient: z.object({
      id: z.string(),
      uniquePatientId: z.string(),
      fullName: z.string(),
      gender: z.string().nullable(),
      dob: z.string().nullable(),
      bloodGroup: z.string().nullable(),
    }),
    note: Note.nullable(),
  }),
  handler: async ({ db, params }) => {
    const appt = await db.appointment.findUnique({
      where: { id: params.appointmentId },
      select: {
        id: true,
        startsAt: true,
        status: true,
        reason: true,
        consultationType: true,
        patient: {
          select: { id: true, uniquePatientId: true, fullName: true, gender: true, dob: true, bloodGroup: true },
        },
        structuredNote: { select: noteSelect },
      },
    });
    if (!appt) throw notFound('Appointment');
    const { patient, structuredNote, ...appointment } = appt;
    return {
      appointment,
      patient: { ...patient, dob: patient.dob ? patient.dob.toISOString().slice(0, 10) : null },
      note: structuredNote ? noteView(structuredNote) : null,
    };
  },
});

const NoteBody = z.strictObject({
  chiefComplaint: z.string().trim().max(4000).nullable().optional(),
  examinationFindings: z.string().trim().max(20000).nullable().optional(),
  diagnosis: z.string().trim().max(4000).nullable().optional(),
  treatmentPlan: z.string().trim().max(20000).nullable().optional(),
  followUpDate: DateOnly.nullable().optional(),
  referral: z.string().trim().max(2000).nullable().optional(),
  /** Required when a note already exists (optimistic concurrency). */
  version: z.number().int().min(1).optional(),
});

route(consultationsRouter, {
  method: 'PUT',
  path: '/:appointmentId',
  summary: 'Save the consultation note draft (create, or update at the given version)',
  action: 'encounter.write',
  resource,
  params: Params,
  body: NoteBody,
  response: Note,
  handler: async ({ db, actor, params, body }) => {
    const appt = await ownAppointment(db, params.appointmentId, actor?.doctorId ?? null);
    const { version, followUpDate, ...text } = body;
    const data = {
      ...text,
      ...(followUpDate !== undefined && { followUpDate: followUpDate ? toDateOnly(followUpDate) : null }),
    };
    if (followUpDate && !data.followUpDate) throw badRequest('followUpDate must be a real calendar date');

    const existing = await db.consultationNote.findUnique({
      where: { appointmentId: appt.id },
      select: { id: true, version: true },
    });
    if (!existing) {
      const created = await db.consultationNote.create({
        data: {
          ...data,
          appointmentId: appt.id,
          patientId: appt.patientId,
          doctorId: appt.doctorId,
          hospitalId: appt.hospitalId,
        },
        select: noteSelect,
      });
      return noteView(created);
    }
    if (version === undefined) throw conflict('VERSION_REQUIRED', 'Reload the note: it was already saved');
    const { count } = await db.consultationNote.updateMany({
      where: { id: existing.id, version },
      data: { ...data, version: { increment: 1 } },
    });
    if (!count) throw conflict('STALE_VERSION', 'The note was changed elsewhere. Reload before saving.');
    return noteView(await db.consultationNote.findUniqueOrThrow({ where: { id: existing.id }, select: noteSelect }));
  },
});

route(consultationsRouter, {
  method: 'POST',
  path: '/:appointmentId/quick-note',
  summary: 'Append a timestamped line to the examination findings (teleconsultation notes)',
  action: 'encounter.write',
  resource,
  params: Params,
  body: z.strictObject({ note: z.string().trim().min(1).max(4000) }),
  status: 200,
  response: Note,
  handler: async ({ db, actor, params, body }) => {
    const appt = await ownAppointment(db, params.appointmentId, actor?.doctorId ?? null);
    const line = `[${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC] ${body.note}`;
    // Lock the note row (if any) so two quick notes never overwrite each other.
    const rows = await db.$queryRaw<Array<{ id: string; examinationFindings: string | null }>>`
      SELECT id, "examinationFindings" FROM consultation_notes WHERE "appointmentId" = ${appt.id} FOR UPDATE`;
    const current = rows[0];
    if (!current) {
      const created = await db.consultationNote
        .create({
          data: {
            appointmentId: appt.id,
            patientId: appt.patientId,
            doctorId: appt.doctorId,
            hospitalId: appt.hospitalId,
            examinationFindings: line,
          },
          select: noteSelect,
        })
        .catch((err: unknown) => {
          if ((err as { code?: string }).code === 'P2002')
            throw conflict('RETRY', 'The note was just created; send the line again');
          throw err;
        });
      return noteView(created);
    }
    const findings = current.examinationFindings ? `${current.examinationFindings}\n${line}` : line;
    if (findings.length > 20000) throw badRequest('The examination findings are full; edit the note instead');
    const updated = await db.consultationNote.update({
      where: { id: current.id },
      data: { examinationFindings: findings, version: { increment: 1 } },
      select: noteSelect,
    });
    return noteView(updated);
  },
});
