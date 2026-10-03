// /api/v1/appointments — booking, the patient's and the doctor's lists, cancel
// and status changes (B-30).
// • A booking must be a real free slot: the doctor's weekly grid for that day,
//   not on leave, not in the past; the active-slot partial unique index turns a
//   race into 409 SLOT_TAKEN. Tenant comes from the doctor, never the request.
// • Booking grants the appointment's clinician the default consent (§3.4) unless
//   the patient declines; the patient is notified through the outbox.
// • Status changes follow a fixed machine with compare-and-set; cancelling needs
//   a reason from staff and is only possible before the appointment starts.
import { z } from 'zod';
import type { AppointmentStatus, Prisma } from '@prisma/client';
import { guardedRouter } from '../../platform/http/policy.ts';
import { cursorArgs, DateOnly, HHMM, Id, Iso, page, route } from '../../platform/http/route.ts';
import { badRequest, conflict, notFound } from '../../platform/http/errors.ts';
import { grantConsent } from '../../platform/consent/grants.ts';
import { notifyUser } from '../../platform/outbox/outbox.ts';
import {
  DEFAULT_TIME_ZONE,
  hhmmToMinutes,
  instantToZoned,
  isCalendarDate,
  localDayRange,
  minutesToHhmm,
  toDateOnly,
  zonedToInstant,
} from '../../platform/time/zoned.ts';

export const appointmentsRouter = guardedRouter('backend/src/modules/appointments/routes.ts');

const STATUSES = ['scheduled', 'confirmed', 'completed', 'cancelled', 'no_show', 'walk_in'] as const;
export const NEXT_STATUS: Record<AppointmentStatus, readonly AppointmentStatus[]> = {
  scheduled: ['confirmed', 'completed', 'no_show', 'cancelled'],
  confirmed: ['completed', 'no_show', 'cancelled'],
  walk_in: ['completed', 'no_show', 'cancelled'],
  completed: [],
  cancelled: [],
  no_show: [],
};

export const Appointment = z.object({
  id: z.string(),
  startsAt: Iso,
  endsAt: Iso,
  /** Calendar date and times in the hospital's time zone. */
  date: z.string(),
  slotStart: z.string(),
  slotEnd: z.string(),
  status: z.enum(STATUSES),
  reason: z.string().nullable(),
  consultationType: z.enum(['in_person', 'online']),
  tokenNumber: z.number().int(),
  cancellationReason: z.string().nullable(),
  patient: z.object({ id: z.string(), uniquePatientId: z.string(), fullName: z.string() }),
  doctor: z.object({ id: z.string(), fullName: z.string(), specialization: z.string().nullable() }),
  hospital: z.object({ id: z.string(), name: z.string() }),
  rated: z.boolean(),
});
export const appointmentSelect = {
  id: true,
  startsAt: true,
  endsAt: true,
  status: true,
  reason: true,
  consultationType: true,
  tokenNumber: true,
  cancellationReason: true,
  patient: { select: { id: true, uniquePatientId: true, fullName: true } },
  doctor: { select: { id: true, fullName: true, specialization: true } },
  hospital: { select: { id: true, name: true, timeZone: true } },
  rating: { select: { id: true } },
} as const satisfies Prisma.AppointmentSelect;
type Row = Prisma.AppointmentGetPayload<{ select: typeof appointmentSelect }>;
export const appointmentView = ({ hospital, rating, ...a }: Row) => {
  const tz = hospital.timeZone || DEFAULT_TIME_ZONE;
  const start = instantToZoned(a.startsAt, tz);
  return {
    ...a,
    hospital: { id: hospital.id, name: hospital.name },
    date: start.date,
    slotStart: minutesToHhmm(start.minutes),
    slotEnd: minutesToHhmm(instantToZoned(a.endsAt, tz).minutes),
    rated: !!rating,
  };
};

// ── booking ──────────────────────────────────────────────────────────────────

route(appointmentsRouter, {
  method: 'POST',
  path: '/',
  summary: 'Book a free slot with a doctor (the patient)',
  action: 'appointment.write',
  resource: ['doctor', 'body.doctorId'],
  idempotent: true,
  rateLimit: 'search',
  body: z.strictObject({
    doctorId: Id,
    date: DateOnly,
    slotStart: HHMM,
    consultationType: z.enum(['in_person', 'online']).default('in_person'),
    reason: z.string().trim().min(3).max(2000),
    consentToClinician: z.boolean().default(true),
  }),
  response: Appointment.extend({ consentGrantId: z.string().nullable() }),
  handler: async ({ db, actor, body }) => {
    if (actor?.role !== 'patient' || !actor.patientId) throw badRequest('Only patients book appointments here');
    if (!isCalendarDate(body.date)) throw badRequest('date must be a real calendar date');
    const doctor = await db.doctor.findUnique({
      where: { id: body.doctorId },
      select: {
        id: true,
        userId: true,
        fullName: true,
        status: true,
        offersOnlineConsult: true,
        hospitalId: true,
        hospital: { select: { timeZone: true, status: true } },
      },
    });
    if (!doctor || doctor.status !== 'approved') throw notFound('Doctor');
    if (!doctor.hospitalId || doctor.hospital?.status !== 'approved')
      throw conflict('DOCTOR_NOT_BOOKABLE', 'This doctor is not yet attached to an approved hospital or clinic');
    if (body.consultationType === 'online' && !doctor.offersOnlineConsult)
      throw badRequest('This doctor does not offer online consultations');
    const tz = doctor.hospital.timeZone || DEFAULT_TIME_ZONE;

    // The slot must be on the doctor's grid for that weekday, not on leave, not past.
    const minute = hhmmToMinutes(body.slotStart) as number;
    const dayOfWeek = new Date(`${body.date}T00:00:00.000Z`).getUTCDay();
    const day = await db.doctorAvailability.findFirst({
      where: { doctorId: doctor.id, dayOfWeek, isActive: true, deletedAt: null },
    });
    if (!day) throw conflict('NOT_AVAILABLE', 'The doctor does not work on that day');
    const onGrid =
      minute >= day.startMinute &&
      minute + day.slotDurationMinutes <= day.endMinute &&
      (minute - day.startMinute) % day.slotDurationMinutes === 0;
    if (!onGrid) throw conflict('NOT_AVAILABLE', 'That time is not one of the doctor’s slots');
    if (await db.doctorLeave.findFirst({ where: { doctorId: doctor.id, leaveDate: toDateOnly(body.date) as Date } }))
      throw conflict('NOT_AVAILABLE', 'The doctor is on leave that day');
    const startsAt = zonedToInstant(body.date, minute, tz);
    if (startsAt.getTime() <= Date.now()) throw conflict('NOT_AVAILABLE', 'That slot has already passed');
    const endsAt = new Date(startsAt.getTime() + day.slotDurationMinutes * 60_000);

    // Token: the next number for this doctor that day (display only; uniqueness is the slot index).
    const range = localDayRange(body.date, tz);
    // The patient's context sees only their own rows: count the day's bookings through the
    // definer function that exposes booked times only.
    const [booked] = await db.$queryRaw<Array<{ n: bigint }>>`
      SELECT count(*) AS n FROM mv_booked_slots(${doctor.id}, ${range.gte}, ${range.lt})`;
    const tokenNumber = 1 + Number(booked?.n ?? 0);

    const created = await db.appointment
      .create({
        data: {
          patientId: actor.patientId,
          doctorId: doctor.id,
          hospitalId: doctor.hospitalId,
          startsAt,
          endsAt,
          reason: body.reason,
          consultationType: body.consultationType,
          status: 'scheduled',
          tokenNumber,
        },
        select: appointmentSelect,
      })
      .catch((err: unknown) => {
        if ((err as { code?: string }).code === 'P2002')
          throw conflict('SLOT_TAKEN', 'This slot has just been booked. Please pick another.');
        throw err;
      });

    let consentGrantId: string | null = null;
    if (body.consentToClinician && doctor.userId) {
      const grant = await grantConsent(db, {
        patientId: actor.patientId,
        granteeUserId: doctor.userId,
        purpose: 'TREATMENT',
        validUntil: new Date(endsAt.getTime() + 30 * 86_400_000),
        sourceAppointmentId: created.id,
        actorUserId: actor.userId,
        source: 'booking',
      });
      consentGrantId = grant.id;
    }
    const view = appointmentView(created);
    await notifyUser(
      db,
      {
        userId: actor.userId,
        type: 'appointment',
        title: 'Appointment booked',
        message: `Your appointment with Dr. ${doctor.fullName} on ${view.date} at ${view.slotStart} is booked (token ${tokenNumber}).`,
        metadata: { appointmentId: created.id },
      },
      doctor.hospitalId,
    );
    return { ...view, consentGrantId };
  },
});

route(appointmentsRouter, {
  method: 'GET',
  path: '/mine',
  summary: 'My appointments (newest first)',
  action: 'self.read',
  resource: 'self',
  paginated: true,
  response: z.array(Appointment),
  handler: async ({ db, actor, page: p }) => {
    const rows = await db.appointment.findMany({
      where: { patientId: actor?.patientId as string, deletedAt: null },
      orderBy: [{ startsAt: 'desc' }, { id: 'desc' }],
      select: appointmentSelect,
      ...cursorArgs(p),
    });
    return page(rows.map(appointmentView), p.take);
  },
});

route(appointmentsRouter, {
  method: 'GET',
  path: '/doctor/:doctorId',
  summary: 'A doctor’s own appointments (filter by local date / status)',
  action: 'clinician.records',
  resource: ['doctor', 'params.doctorId'],
  params: z.strictObject({ doctorId: Id }),
  query: z.strictObject({ date: DateOnly.optional(), status: z.enum(STATUSES).optional() }),
  paginated: true,
  response: z.array(Appointment),
  handler: async ({ db, params, query, page: p }) => {
    let startsAt: { gte: Date; lt: Date } | undefined;
    if (query.date) {
      if (!isCalendarDate(query.date)) throw badRequest('date must be a real calendar date');
      const d = await db.doctor.findUnique({
        where: { id: params.doctorId },
        select: { hospital: { select: { timeZone: true } } },
      });
      startsAt = localDayRange(query.date, d?.hospital?.timeZone || DEFAULT_TIME_ZONE);
    }
    const rows = await db.appointment.findMany({
      where: {
        doctorId: params.doctorId,
        deletedAt: null,
        ...(startsAt && { startsAt }),
        ...(query.status && { status: query.status }),
      },
      orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
      select: appointmentSelect,
      ...cursorArgs(p),
    });
    return page(rows.map(appointmentView), p.take);
  },
});

// ── changes ──────────────────────────────────────────────────────────────────

route(appointmentsRouter, {
  method: 'POST',
  path: '/:id/cancel',
  summary: 'Cancel before it starts (the patient, the doctor or hospital staff; staff give a reason)',
  action: 'appointment.write',
  resource: ['appointment', 'params.id'],
  params: z.strictObject({ id: Id }),
  body: z.strictObject({ reason: z.string().trim().min(3).max(1000).optional() }),
  status: 200,
  response: Appointment,
  handler: async ({ db, actor, params, body }) => {
    if (actor?.role !== 'patient' && !body.reason) throw badRequest('Give the reason for cancelling');
    const { count } = await db.appointment.updateMany({
      where: { id: params.id, status: { in: ['scheduled', 'confirmed', 'walk_in'] }, startsAt: { gt: new Date() } },
      data: {
        status: 'cancelled',
        cancelledBy: actor?.userId as string,
        cancellationReason: body.reason ?? 'Cancelled by the patient',
        version: { increment: 1 },
      },
    });
    if (!count) {
      const a = await db.appointment.findUnique({ where: { id: params.id }, select: { status: true } });
      if (!a) throw notFound('Appointment');
      throw conflict(
        'NOT_CANCELLABLE',
        a.status === 'cancelled' ? 'Already cancelled' : 'Only upcoming appointments can be cancelled',
      );
    }
    return appointmentView(
      await db.appointment.findUniqueOrThrow({ where: { id: params.id }, select: appointmentSelect }),
    );
  },
});

route(appointmentsRouter, {
  method: 'POST',
  path: '/:id/status',
  summary: 'Move an appointment along (confirmed, completed, no-show) — compare-and-set',
  action: 'appointment.write',
  resource: ['appointment', 'params.id'],
  params: z.strictObject({ id: Id }),
  body: z.strictObject({ from: z.enum(STATUSES), to: z.enum(['confirmed', 'completed', 'no_show']) }),
  status: 200,
  response: Appointment,
  handler: async ({ db, actor, params, body }) => {
    if (actor?.role === 'patient') throw badRequest('Patients can only cancel');
    if (!NEXT_STATUS[body.from].includes(body.to))
      throw badRequest(`A ${body.from} appointment cannot become ${body.to}`);
    const { count } = await db.appointment.updateMany({
      where: { id: params.id, status: body.from },
      data: { status: body.to, version: { increment: 1 } },
    });
    if (!count) {
      const a = await db.appointment.findUnique({ where: { id: params.id }, select: { status: true } });
      if (!a) throw notFound('Appointment');
      throw conflict('STATUS_CHANGED', `The appointment is already ${a.status}`);
    }
    return appointmentView(
      await db.appointment.findUniqueOrThrow({ where: { id: params.id }, select: appointmentSelect }),
    );
  },
});
