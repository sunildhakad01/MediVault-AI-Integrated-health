// /api/v1/patients — the signed-in patient's own profile, ABHA linkage, and
// medication reminders; plus duplicate-patient detection for reception (5.13):
// exact phone + date of birth, or name similarity ≥ 0.6 (pg_trgm), returned as
// candidates to review — nothing is merged.
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { guardedRouter } from '../../platform/http/policy.ts';
import { cursorArgs, DateOnly, HHMM, Id, Iso, page, Phone, route } from '../../platform/http/route.ts';
import { AppError, badRequest, conflict, notFound } from '../../platform/http/errors.ts';
import { callProvider } from '../../platform/outbound/breaker.ts';
import { instantToZoned, toDateOnly } from '../../platform/time/zoned.ts';

export const patientsRouter = guardedRouter('backend/src/modules/patients/routes.ts');

const Profile = z.object({
  id: z.string(),
  uniquePatientId: z.string(),
  fullName: z.string(),
  phone: z.string().nullable(),
  alternatePhone: z.string().nullable(),
  email: z.string().nullable(),
  dob: z.string().nullable(),
  gender: z.string().nullable(),
  bloodGroup: z.string().nullable(),
  address: z.string().nullable(),
  city: z.string().nullable(),
  state: z.string().nullable(),
  pincode: z.string().nullable(),
  emergencyContact: z.unknown().nullable(),
  healthInfo: z.unknown().nullable(),
  abhaId: z.string().nullable(),
  abhaVerified: z.boolean(),
  version: z.number().int(),
});
const profileSelect = {
  id: true,
  uniquePatientId: true,
  fullName: true,
  phone: true,
  alternatePhone: true,
  email: true,
  dob: true,
  gender: true,
  bloodGroup: true,
  address: true,
  city: true,
  state: true,
  pincode: true,
  emergencyContact: true,
  healthInfo: true,
  version: true,
  user: { select: { abhaId: true, abhaVerified: true } },
} as const satisfies Prisma.PatientSelect;
type ProfileRow = Prisma.PatientGetPayload<{ select: typeof profileSelect }>;
const profileView = ({ user, dob, ...p }: ProfileRow) => ({
  ...p,
  dob: dob ? dob.toISOString().slice(0, 10) : null,
  abhaId: user?.abhaId ?? null,
  abhaVerified: user?.abhaVerified ?? false,
});

const GENDERS = ['Male', 'Female', 'Other', 'Prefer not to say'] as const;
const BLOOD = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-', 'Unknown'] as const;
const EmergencyContact = z.strictObject({
  name: z.string().trim().max(200),
  phone: Phone,
  relation: z.string().trim().max(50).optional(),
  alternatePhone: Phone.optional(),
});
/** Self-reported health information (free text the patient enters; never coded here). */
const HealthInfo = z.strictObject({
  allergies: z.array(z.string().trim().max(200)).max(50).optional(),
  chronicConditions: z.array(z.string().trim().max(200)).max(50).optional(),
  currentMedications: z.array(z.string().trim().max(200)).max(50).optional(),
  familyHistory: z.string().trim().max(2000).optional(),
  height: z.number().min(30).max(272).optional(),
  weight: z.number().min(1).max(500).optional(),
  lifestyle: z.strictObject({ smoking: z.boolean().optional(), alcohol: z.boolean().optional() }).optional(),
});
const PastDate = DateOnly.refine((d) => d <= new Date().toISOString().slice(0, 10), 'cannot be in the future');

route(patientsRouter, {
  method: 'POST',
  path: '/register',
  summary: 'Create my patient profile (once)',
  action: 'self.write',
  resource: 'none',
  idempotent: true,
  body: z.strictObject({
    fullName: z.string().trim().min(2).max(200),
    phone: Phone,
    alternatePhone: Phone.optional(),
    dob: PastDate.optional(),
    gender: z.enum(GENDERS).optional(),
    bloodGroup: z.enum(BLOOD).optional(),
    email: z.email().max(254).optional(),
    address: z.string().trim().max(500).optional(),
    city: z.string().trim().max(100).optional(),
    state: z.string().trim().max(100).optional(),
    pincode: z
      .string()
      .regex(/^\d{6}$/)
      .optional(),
    emergencyContact: EmergencyContact.optional(),
  }),
  response: z.object({ id: z.string(), uniquePatientId: z.string() }),
  handler: async ({ db, actor, body }) => {
    if (actor?.role !== 'patient') throw badRequest('Only patient accounts have a patient profile');
    if (await db.patient.count({ where: { userId: actor.userId } }))
      throw conflict('ALREADY_REGISTERED', 'Your patient profile already exists');
    return db.patient.create({
      data: {
        ...body,
        userId: actor.userId,
        dob: body.dob ? toDateOnly(body.dob) : null,
        emergencyContact: body.emergencyContact ?? undefined,
      },
      select: { id: true, uniquePatientId: true },
    });
  },
});

route(patientsRouter, {
  method: 'GET',
  path: '/me',
  summary: 'My patient profile',
  action: 'self.read',
  resource: 'self',
  response: Profile,
  handler: async ({ db, actor }) => {
    const p = await db.patient.findUnique({ where: { id: actor?.patientId ?? '__none__' }, select: profileSelect });
    if (!p) throw notFound('Patient profile');
    return profileView(p);
  },
});

route(patientsRouter, {
  method: 'PUT',
  path: '/me',
  summary: 'Update my profile (phone changes go through the verified contact flow)',
  action: 'self.write',
  resource: 'self',
  body: z.strictObject({
    version: z.number().int().min(1),
    fullName: z.string().trim().min(2).max(200).optional(),
    alternatePhone: Phone.nullable().optional(),
    email: z.email().max(254).nullable().optional(),
    dob: PastDate.nullable().optional(),
    gender: z.enum(GENDERS).nullable().optional(),
    bloodGroup: z.enum(BLOOD).nullable().optional(),
    address: z.string().trim().max(500).nullable().optional(),
    city: z.string().trim().max(100).nullable().optional(),
    state: z.string().trim().max(100).nullable().optional(),
    pincode: z
      .string()
      .regex(/^\d{6}$/)
      .nullable()
      .optional(),
    emergencyContact: EmergencyContact.nullable().optional(),
    healthInfo: HealthInfo.optional(),
  }),
  response: Profile,
  handler: async ({ db, actor, body }) => {
    const { version, dob, emergencyContact, ...rest } = body;
    const data: Prisma.PatientUpdateManyMutationInput = {
      ...rest,
      ...(dob !== undefined && { dob: dob ? toDateOnly(dob) : null }),
      ...(emergencyContact !== undefined && { emergencyContact: emergencyContact ?? {} }),
      version: { increment: 1 },
    };
    const { count } = await db.patient.updateMany({ where: { id: actor?.patientId ?? '__none__', version }, data });
    if (!count) {
      if (!(await db.patient.count({ where: { id: actor?.patientId ?? '__none__' } })))
        throw notFound('Patient profile');
      throw conflict('STALE_VERSION', 'Your profile changed elsewhere. Reload and try again.');
    }
    return profileView(
      await db.patient.findUniqueOrThrow({ where: { id: actor?.patientId as string }, select: profileSelect }),
    );
  },
});

// ── ABHA (Ayushman Bharat Health Account) ────────────────────────────────────

route(patientsRouter, {
  method: 'POST',
  path: '/me/abha',
  summary: 'Link my 14-digit ABHA number (unverified until checked with ABDM)',
  action: 'self.write',
  resource: 'self',
  body: z.strictObject({
    abhaId: z
      .string()
      .transform((v) => v.replace(/-/g, ''))
      .pipe(z.string().regex(/^\d{14}$/, 'ABHA number must be 14 digits')),
  }),
  status: 200,
  response: z.object({ abhaId: z.string(), abhaVerified: z.boolean() }),
  handler: async ({ db, actor, body }) => {
    const taken = await db.user.count({ where: { abhaId: body.abhaId, NOT: { userId: actor?.userId as string } } });
    if (taken) throw conflict('ABHA_IN_USE', 'This ABHA number is linked to another account');
    await db.user.update({
      where: { userId: actor?.userId as string },
      data: { abhaId: body.abhaId, abhaVerified: false },
    });
    return { abhaId: body.abhaId, abhaVerified: false };
  },
});

route(patientsRouter, {
  method: 'POST',
  path: '/me/abha/verify',
  summary: 'Check my linked ABHA number with the ABDM sandbox',
  action: 'self.write',
  resource: 'self',
  rateLimit: 'otp',
  status: 200,
  response: z.object({ abhaVerified: z.boolean() }),
  handler: async ({ db, actor }) => {
    const user = await db.user.findUniqueOrThrow({
      where: { userId: actor?.userId as string },
      select: { abhaId: true, abhaVerified: true },
    });
    if (!user.abhaId) throw badRequest('Link an ABHA number first');
    if (user.abhaVerified) return { abhaVerified: true };
    if (!process.env.ABDM_CLIENT_ID || !process.env.ABDM_CLIENT_SECRET)
      throw new AppError(501, 'ABDM_NOT_CONFIGURED', 'ABHA verification is not configured on this server');
    const base = process.env.ABDM_BASE_URL || 'https://dev.abdm.gov.in';
    const found = await callProvider('abdm', { timeoutMs: 15_000 }, async (signal) => {
      const session = await fetch(`${base}/gateway/v0.5/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clientId: process.env.ABDM_CLIENT_ID, clientSecret: process.env.ABDM_CLIENT_SECRET }),
        signal,
      });
      if (!session.ok) throw new AppError(502, 'ABDM_UNAVAILABLE', 'ABDM could not be reached. Try again later.');
      const { accessToken } = (await session.json()) as { accessToken?: string };
      if (!accessToken) throw new AppError(502, 'ABDM_UNAVAILABLE', 'ABDM could not be reached. Try again later.');
      const search = await fetch(`${base}/gateway/v1/registration/aadhaar/searchByHealthId`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
        body: JSON.stringify({ healthId: user.abhaId }),
        signal,
      });
      return search.status === 200;
    }).catch((err: unknown) => {
      // Upstream details are never passed to the client.
      if (err instanceof AppError) throw err;
      throw new AppError(502, 'ABDM_UNAVAILABLE', 'ABDM could not be reached. Try again later.');
    });
    if (found) await db.user.update({ where: { userId: actor?.userId as string }, data: { abhaVerified: true } });
    return { abhaVerified: found };
  },
});

// ── medication reminders ─────────────────────────────────────────────────────

const Reminder = z.object({
  id: z.string(),
  prescriptionId: z.string().nullable(),
  medicineName: z.string(),
  frequency: z.string(),
  reminderTimes: z.array(z.string()),
  note: z.string().nullable(),
  active: z.boolean(),
  createdAt: Iso,
});
const reminderSelect = {
  id: true,
  prescriptionId: true,
  medicineName: true,
  frequency: true,
  reminderTimes: true,
  note: true,
  active: true,
  createdAt: true,
} as const satisfies Prisma.MedicationReminderSelect;

route(patientsRouter, {
  method: 'GET',
  path: '/me/reminders',
  summary: 'My medication reminders',
  action: 'self.read',
  resource: 'self',
  paginated: true,
  response: z.array(Reminder),
  handler: async ({ db, actor, page: p }) => {
    const rows = await db.medicationReminder.findMany({
      where: { patientId: actor?.patientId as string, deletedAt: null },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: reminderSelect,
      ...cursorArgs(p),
    });
    return page(rows, p.take);
  },
});

route(patientsRouter, {
  method: 'PUT',
  path: '/me/reminders',
  summary: 'Create or update the reminder for one medicine of one of my prescriptions',
  action: 'self.write',
  resource: 'self',
  body: z.strictObject({
    prescriptionId: Id,
    medicineName: z.string().trim().min(1).max(200),
    frequency: z.string().trim().min(1).max(20).default('OD'),
    reminderTimes: z.array(HHMM).min(1).max(8),
    note: z.string().trim().max(500).nullable().optional(),
  }),
  response: Reminder,
  handler: async ({ db, actor, body }) => {
    const patientId = actor?.patientId as string;
    const rx = await db.prescription.findFirst({
      where: { id: body.prescriptionId, patientId, status: 'ISSUED', deletedAt: null },
      select: { id: true },
    });
    if (!rx) throw notFound('Prescription');
    const times = [...new Set(body.reminderTimes)].sort();
    return db.medicationReminder.upsert({
      where: {
        patientUserId_prescriptionId_medicineName: {
          patientUserId: actor?.userId as string,
          prescriptionId: rx.id,
          medicineName: body.medicineName,
        },
      },
      create: {
        patientUserId: actor?.userId as string,
        patientId,
        prescriptionId: rx.id,
        medicineName: body.medicineName,
        frequency: body.frequency,
        reminderTimes: times,
        note: body.note ?? null,
      },
      update: {
        frequency: body.frequency,
        reminderTimes: times,
        note: body.note ?? null,
        active: true,
        version: { increment: 1 },
      },
      select: reminderSelect,
    });
  },
});

route(patientsRouter, {
  method: 'POST',
  path: '/me/reminders/:id/active',
  summary: 'Switch a reminder on or off',
  action: 'self.write',
  resource: ['medication_reminder', 'params.id'],
  params: z.strictObject({ id: Id }),
  body: z.strictObject({ active: z.boolean() }),
  status: 200,
  response: Reminder,
  handler: async ({ db, actor, params, body }) => {
    const { count } = await db.medicationReminder.updateMany({
      where: { id: params.id, patientId: actor?.patientId as string, deletedAt: null },
      data: { active: body.active, version: { increment: 1 } },
    });
    if (!count) throw notFound('Reminder');
    return db.medicationReminder.findUniqueOrThrow({ where: { id: params.id }, select: reminderSelect });
  },
});

// ── duplicate detection for reception (no merge) ─────────────────────────────

route(patientsRouter, {
  method: 'GET',
  path: '/duplicates',
  summary:
    'Possible existing records before registering a walk-in: same phone + date of birth, or a similar name (≥ 0.6)',
  action: 'patient.read',
  resource: 'tenant',
  rateLimit: 'search',
  query: z.strictObject({
    fullName: z.string().trim().min(2).max(200),
    phone: Phone.optional(),
    dob: DateOnly.optional(),
  }),
  response: z.array(
    z.object({
      uniquePatientId: z.string(),
      fullName: z.string(),
      matchedOn: z.enum(['phone_and_dob', 'name']),
      nameSimilarity: z.number(),
      phoneLast4: z.string().nullable(),
      birthYear: z.number().int().nullable(),
    }),
  ),
  handler: async ({ db, query }) => {
    const rows = await db.$queryRaw<
      Array<{
        uniquePatientId: string;
        fullName: string;
        exact: boolean;
        sim: number;
        phone: string | null;
        dob: Date | null;
      }>
    >`
      SELECT "uniquePatientId", "fullName", phone, dob,
             (phone = ${query.phone ?? null} AND dob = ${query.dob ?? null}::date) AS exact,
             similarity("fullName", ${query.fullName}) AS sim
      FROM patients
      WHERE "deletedAt" IS NULL
        AND ((phone = ${query.phone ?? null} AND dob = ${query.dob ?? null}::date)
             OR similarity("fullName", ${query.fullName}) >= 0.6)
      ORDER BY exact DESC, sim DESC
      LIMIT 10`;
    // Candidates carry only what reception needs to ask "is this you?".
    return rows.map((r) => ({
      uniquePatientId: r.uniquePatientId,
      fullName: r.fullName,
      matchedOn: r.exact ? ('phone_and_dob' as const) : ('name' as const),
      nameSimilarity: Math.round(Number(r.sim) * 100) / 100,
      phoneLast4: r.phone ? r.phone.slice(-4) : null,
      birthYear: r.dob ? r.dob.getUTCFullYear() : null,
    }));
  },
});

/** Whole years between a date of birth and a calendar date (both YYYY-MM-DD). */
export function ageOn(dob: string, today: string): number {
  const [by, bm, bd] = dob.split('-').map(Number) as [number, number, number];
  const [ty, tm, td] = today.split('-').map(Number) as [number, number, number];
  return ty - by - (tm < bm || (tm === bm && td < bd) ? 1 : 0);
}

route(patientsRouter, {
  method: 'GET',
  path: '/:patientId/banner',
  summary:
    'Patient identity banner for a clinical screen: name, age/sex, MRN, allergy status, active hospital (brief §6 Phase 8.4)',
  action: 'patient.banner',
  resource: ['patient', 'params.patientId'],
  params: z.strictObject({ patientId: Id }),
  response: z.object({
    id: z.string(),
    uniquePatientId: z.string(),
    fullName: z.string(),
    dob: z.string().nullable(),
    age: z.number().int().nullable(),
    gender: z.string().nullable(),
    allergyStatus: z.enum(['NO_KNOWN_ALLERGIES', 'KNOWN_ALLERGIES', 'NOT_YET_ASSESSED']),
    allergyStatusRecordedAt: Iso.nullable(),
    /** What the patient typed in their profile — unverified, never an assessment. */
    patientReportedAllergies: z.array(z.string()),
    hospital: z.object({ id: z.string(), name: z.string() }).nullable(),
  }),
  handler: async ({ db, actor, params }) => {
    const [p, hospital] = await Promise.all([
      db.patient.findUniqueOrThrow({
        where: { id: params.patientId },
        select: {
          id: true,
          uniquePatientId: true,
          fullName: true,
          dob: true,
          gender: true,
          allergyStatus: true,
          allergyStatusRecordedAt: true,
          healthInfo: true,
        },
      }),
      actor?.activeHospitalId
        ? db.hospital.findUnique({ where: { id: actor.activeHospitalId }, select: { id: true, name: true } })
        : null,
    ]);
    const dob = p.dob ? p.dob.toISOString().slice(0, 10) : null;
    const reported = (p.healthInfo as { allergies?: unknown } | null)?.allergies;
    return {
      id: p.id,
      uniquePatientId: p.uniquePatientId,
      fullName: p.fullName,
      dob,
      age: dob ? ageOn(dob, instantToZoned(new Date()).date) : null,
      gender: p.gender,
      allergyStatus: p.allergyStatus,
      allergyStatusRecordedAt: p.allergyStatusRecordedAt,
      patientReportedAllergies: Array.isArray(reported) ? reported.map(String).slice(0, 50) : [],
      hospital,
    };
  },
});
