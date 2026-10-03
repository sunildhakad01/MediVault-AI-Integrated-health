// /api/v1/availability/:doctorId — a doctor's weekly hours, leave days and free
// slots. Hours and leave are public (booking page); only the doctor themself (or
// their hospital admin) changes them. Free slots subtract booked appointments,
// read through mv_booked_slots (no patient data).
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { guardedRouter } from '../../platform/http/policy.ts';
import { DateOnly, HHMM, Id, Iso, route } from '../../platform/http/route.ts';
import { badRequest, conflict, notFound } from '../../platform/http/errors.ts';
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
import { SETTINGS } from '../config/routes.ts';

export const scheduleRouter = guardedRouter('backend/src/modules/schedule/routes.ts');

const DoctorParams = z.strictObject({ doctorId: Id });
const own: { action: 'clinician.schedule'; resource: ['doctor', string] } = {
  action: 'clinician.schedule',
  resource: ['doctor', 'params.doctorId'],
};

const Day = z.object({
  dayOfWeek: z.number().int(),
  isActive: z.boolean(),
  startTime: z.string(),
  endTime: z.string(),
  slotDurationMinutes: z.number().int(),
  maxPatients: z.number().int(),
});
const Leave = z.object({ id: z.string(), leaveDate: z.string(), reason: z.string().nullable() });

type DayRow = {
  dayOfWeek: number;
  isActive: boolean;
  startMinute: number;
  endMinute: number;
  slotDurationMinutes: number;
  maxPatients: number;
};
const dayView = (r: DayRow) => ({
  dayOfWeek: r.dayOfWeek,
  isActive: r.isActive,
  startTime: minutesToHhmm(r.startMinute),
  endTime: minutesToHhmm(r.endMinute),
  slotDurationMinutes: r.slotDurationMinutes,
  maxPatients: r.maxPatients,
});
const leaveView = (l: { id: string; leaveDate: Date; reason: string | null }) => ({
  id: l.id,
  leaveDate: l.leaveDate.toISOString().slice(0, 10),
  reason: l.reason,
});

async function doctorExists(db: Prisma.TransactionClient, doctorId: string) {
  const d = await db.doctor.findUnique({ where: { id: doctorId }, select: { id: true } });
  if (!d) throw notFound('Doctor');
}

route(scheduleRouter, {
  method: 'GET',
  path: '/:doctorId',
  summary: 'Weekly hours and upcoming leave days of a doctor',
  public: 'booking page: weekly hours and leave days of a doctor',
  rateLimit: 'search',
  params: DoctorParams,
  response: z.object({ schedule: z.array(Day), leaves: z.array(Leave) }),
  handler: async ({ db, params }) => {
    await doctorExists(db, params.doctorId);
    const [schedule, leaves] = await Promise.all([
      db.doctorAvailability.findMany({
        where: { doctorId: params.doctorId, deletedAt: null },
        orderBy: { dayOfWeek: 'asc' },
      }),
      db.doctorLeave.findMany({
        where: {
          doctorId: params.doctorId,
          leaveDate: { gte: toDateOnly(new Date().toISOString().slice(0, 10)) as Date },
        },
        orderBy: { leaveDate: 'asc' },
        take: 366,
      }),
    ]);
    return { schedule: schedule.map(dayView), leaves: leaves.map(leaveView) };
  },
});

route(scheduleRouter, {
  method: 'PUT',
  path: '/:doctorId',
  summary: 'Replace the weekly schedule (validated first, saved in one transaction)',
  ...own,
  params: DoctorParams,
  body: z.strictObject({
    schedule: z
      .array(
        z.strictObject({
          dayOfWeek: z.number().int().min(0).max(6),
          isActive: z.boolean().default(true),
          startTime: HHMM,
          endTime: HHMM,
          slotDurationMinutes: z.number().int().min(5).max(240).optional(),
          maxPatients: z.number().int().min(1).max(200).default(20),
        }),
      )
      .max(7),
  }),
  response: z.array(Day),
  handler: async ({ db, params, body }) => {
    if (new Set(body.schedule.map((d) => d.dayOfWeek)).size !== body.schedule.length)
      throw badRequest('Each weekday may appear once');
    const setting = await db.systemConfig.findUnique({ where: { key: 'default_slot_duration' } });
    const fallback = SETTINGS.default_slot_duration.safeParse(setting?.value).data ?? 30;
    const rows = body.schedule.map((d) => {
      const startMinute = hhmmToMinutes(d.startTime) as number;
      const endMinute = hhmmToMinutes(d.endTime) as number;
      const slot = d.slotDurationMinutes ?? fallback;
      if (endMinute - startMinute < slot)
        throw badRequest(`Day ${d.dayOfWeek}: the end must be at least one slot after the start`);
      return {
        doctorId: params.doctorId,
        dayOfWeek: d.dayOfWeek,
        isActive: d.isActive,
        startMinute,
        endMinute,
        slotDurationMinutes: slot,
        maxPatients: d.maxPatients,
      };
    });
    // One request transaction: the old schedule is only replaced if the new one is written.
    await db.doctorAvailability.deleteMany({ where: { doctorId: params.doctorId } });
    if (rows.length) await db.doctorAvailability.createMany({ data: rows });
    const saved = await db.doctorAvailability.findMany({
      where: { doctorId: params.doctorId },
      orderBy: { dayOfWeek: 'asc' },
    });
    return saved.map(dayView);
  },
});

route(scheduleRouter, {
  method: 'POST',
  path: '/:doctorId/leave',
  summary: 'Block a leave day',
  ...own,
  params: DoctorParams,
  body: z.strictObject({ leaveDate: DateOnly, reason: z.string().trim().max(500).optional() }),
  response: Leave,
  handler: async ({ db, params, body }) => {
    const day = toDateOnly(body.leaveDate);
    if (!day) throw badRequest('leaveDate must be a real calendar date');
    if (body.leaveDate < new Date().toISOString().slice(0, 10)) throw badRequest('Leave cannot be in the past');
    const existing = await db.doctorLeave.findFirst({ where: { doctorId: params.doctorId, leaveDate: day } });
    if (existing) throw conflict('ALREADY_EXISTS', 'Leave is already recorded for that date');
    const leave = await db.doctorLeave.create({
      data: { doctorId: params.doctorId, leaveDate: day, reason: body.reason ?? null },
    });
    return leaveView(leave);
  },
});

route(scheduleRouter, {
  method: 'DELETE',
  path: '/:doctorId/leave/:leaveId',
  summary: 'Remove a leave day',
  ...own,
  params: z.strictObject({ doctorId: Id, leaveId: Id }),
  status: 200,
  response: z.object({ ok: z.literal(true) }),
  handler: async ({ db, params }) => {
    const { count } = await db.doctorLeave.deleteMany({ where: { id: params.leaveId, doctorId: params.doctorId } });
    if (!count) throw notFound('Leave');
    return { ok: true as const };
  },
});

route(scheduleRouter, {
  method: 'GET',
  path: '/:doctorId/slots',
  summary: 'Free slots on a date, in the hospital’s time zone (booked and past slots removed)',
  public: 'booking page: free slots (booked times come from a definer function, no patient data)',
  rateLimit: 'search',
  params: DoctorParams,
  query: z.strictObject({ date: DateOnly }),
  response: z.object({
    date: z.string(),
    timeZone: z.string(),
    available: z.boolean(),
    reason: z.enum(['ON_LEAVE', 'NOT_WORKING']).nullable(),
    slots: z.array(z.object({ slotStart: z.string(), slotEnd: z.string(), startsAt: Iso })),
  }),
  handler: async ({ db, params, query }) => {
    if (!isCalendarDate(query.date)) throw badRequest('date must be a real calendar date');
    const doctor = await db.doctor.findUnique({
      where: { id: params.doctorId },
      select: { id: true, hospital: { select: { timeZone: true } } },
    });
    if (!doctor) throw notFound('Doctor');
    const tz = doctor.hospital?.timeZone || DEFAULT_TIME_ZONE;
    const none = (reason: 'ON_LEAVE' | 'NOT_WORKING') => ({
      date: query.date,
      timeZone: tz,
      available: false,
      reason,
      slots: [],
    });

    const onLeave = await db.doctorLeave.findFirst({
      where: { doctorId: doctor.id, leaveDate: toDateOnly(query.date) as Date },
    });
    if (onLeave) return none('ON_LEAVE');
    const dayOfWeek = new Date(`${query.date}T00:00:00.000Z`).getUTCDay();
    const day = await db.doctorAvailability.findFirst({
      where: { doctorId: doctor.id, dayOfWeek, isActive: true, deletedAt: null },
    });
    if (!day) return none('NOT_WORKING');

    const range = localDayRange(query.date, tz);
    const booked = await db.$queryRaw<Array<{ starts_at: Date }>>`
      SELECT starts_at FROM mv_booked_slots(${doctor.id}, ${range.gte}, ${range.lt})`;
    const taken = new Set(booked.map((b) => instantToZoned(b.starts_at, tz).minutes));
    const now = Date.now();
    const slots = [];
    for (let m = day.startMinute; m + day.slotDurationMinutes <= day.endMinute; m += day.slotDurationMinutes) {
      const startsAt = zonedToInstant(query.date, m, tz);
      if (taken.has(m) || startsAt.getTime() <= now) continue;
      slots.push({ slotStart: minutesToHhmm(m), slotEnd: minutesToHhmm(m + day.slotDurationMinutes), startsAt });
    }
    return { date: query.date, timeZone: tz, available: true, reason: null, slots };
  },
});
