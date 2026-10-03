// /api/v1/doctors — the public directory and profile pages (public fields only),
// a doctor's own profile, self-registration of an independent practitioner, and
// the doctor's patient list (only patients whose consent covers DEMOGRAPHICS).
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { guardedRouter } from '../../platform/http/policy.ts';
import { cursorArgs, Id, Iso, page, Phone, route } from '../../platform/http/route.ts';
import { conflict, forbidden, notFound } from '../../platform/http/errors.ts';
import { professionFromDegree } from '../../platform/authz/profession.ts';
import { consentedPatientIds, type ActorContext } from '../../platform/authz/engine.ts';

export const doctorsRouter = guardedRouter('backend/src/modules/doctors/routes.ts');

/** Fields anyone may see (no contact details, documents or signature). */
const publicSelect = {
  id: true,
  fullName: true,
  gender: true,
  specialization: true,
  degree: true,
  experienceYears: true,
  doctorType: true,
  hospitalId: true,
  department: true,
  designation: true,
  clinicName: true,
  clinicCity: true,
  clinicState: true,
  languagesSpoken: true,
  bio: true,
  profilePhotoUrl: true,
  averageRating: true,
  ratingCount: true,
  offersOnlineConsult: true,
  consultationFeePaise: true,
  availableForHomeVisits: true,
  professionType: true,
  hospital: { select: { id: true, name: true, city: true, state: true } },
} as const satisfies Prisma.DoctorSelect;
const PublicDoctor = z.object({
  id: z.string(),
  fullName: z.string(),
  gender: z.string().nullable(),
  specialization: z.string().nullable(),
  degree: z.string().nullable(),
  experienceYears: z.number().int().nullable(),
  doctorType: z.string().nullable(),
  hospitalId: z.string().nullable(),
  department: z.string().nullable(),
  designation: z.string().nullable(),
  clinicName: z.string().nullable(),
  clinicCity: z.string().nullable(),
  clinicState: z.string().nullable(),
  languagesSpoken: z.array(z.string()),
  bio: z.string().nullable(),
  profilePhotoUrl: z.string().nullable(),
  averageRating: z.number(),
  ratingCount: z.number().int(),
  offersOnlineConsult: z.boolean(),
  consultationFeePaise: z.number().int().nullable(),
  availableForHomeVisits: z.boolean(),
  professionType: z.string().nullable(),
  hospital: z
    .object({ id: z.string(), name: z.string(), city: z.string().nullable(), state: z.string().nullable() })
    .nullable(),
});

const ownSelect = {
  ...publicSelect,
  userId: true,
  phone: true,
  email: true,
  status: true,
  medicalCouncil: true,
  medicalCouncilRegNo: true,
  clinicAddress: true,
  clinicPincode: true,
  clinicPhone: true,
  digitalSignatureUrl: true,
  version: true,
} as const satisfies Prisma.DoctorSelect;
const OwnDoctor = PublicDoctor.extend({
  userId: z.string().nullable(),
  phone: z.string().nullable(),
  email: z.string().nullable(),
  status: z.string(),
  medicalCouncil: z.string().nullable(),
  medicalCouncilRegNo: z.string().nullable(),
  clinicAddress: z.string().nullable(),
  clinicPincode: z.string().nullable(),
  clinicPhone: z.string().nullable(),
  hasSignature: z.boolean(),
  /** The doctor's own signature image (printed on their prescriptions); never on public profiles. */
  digitalSignatureUrl: z.string().nullable(),
  firstLoginCompleted: z.boolean(),
  version: z.number().int(),
});

route(doctorsRouter, {
  method: 'GET',
  path: '/',
  summary: 'Search approved doctors (public directory)',
  public: 'public doctor directory search (approved doctors only)',
  rateLimit: 'search',
  paginated: true,
  query: z.strictObject({
    specialization: z.string().trim().max(100).optional(),
    name: z.string().trim().max(100).optional(),
    city: z.string().trim().max(100).optional(),
    state: z.string().trim().max(100).optional(),
    language: z.string().trim().max(50).optional(),
    minRating: z.coerce.number().min(0).max(5).optional(),
    online: z.enum(['true', 'false']).optional(),
  }),
  response: z.array(PublicDoctor),
  handler: async ({ db, query, page: p }) => {
    const where: Prisma.DoctorWhereInput = { status: 'approved' };
    const and: Prisma.DoctorWhereInput[] = [];
    if (query.specialization) where.specialization = { contains: query.specialization, mode: 'insensitive' };
    if (query.name) where.fullName = { contains: query.name, mode: 'insensitive' };
    if (query.city)
      and.push({
        OR: [
          { clinicCity: { contains: query.city, mode: 'insensitive' } },
          { hospital: { city: { contains: query.city, mode: 'insensitive' } } },
        ],
      });
    if (query.state)
      and.push({
        OR: [
          { clinicState: { contains: query.state, mode: 'insensitive' } },
          { hospital: { state: { contains: query.state, mode: 'insensitive' } } },
        ],
      });
    if (and.length) where.AND = and;
    if (query.language) where.languagesSpoken = { has: query.language };
    if (query.minRating !== undefined) where.averageRating = { gte: query.minRating };
    if (query.online === 'true') where.offersOnlineConsult = true;
    const rows = await db.doctor.findMany({
      where,
      select: publicSelect,
      orderBy: [{ averageRating: 'desc' }, { fullName: 'asc' }, { id: 'asc' }],
      ...cursorArgs(p),
    });
    return page(rows, p.take);
  },
});

route(doctorsRouter, {
  method: 'GET',
  path: '/me',
  summary: 'My doctor profile',
  action: 'clinician.profile',
  resource: 'none',
  response: OwnDoctor,
  handler: async ({ db, actor }) => {
    const d = await db.doctor.findUnique({ where: { userId: actor?.userId as string }, select: ownSelect });
    if (!d) throw notFound('Doctor profile');
    const user = await db.user.findUnique({ where: { userId: actor?.userId as string }, select: { metadata: true } });
    return {
      ...d,
      hasSignature: !!d.digitalSignatureUrl,
      firstLoginCompleted: !!(user?.metadata as { firstLoginCompleted?: boolean } | null)?.firstLoginCompleted,
    };
  },
});

const OwnChanges = z.strictObject({
  version: z.number().int().min(1),
  fullName: z.string().trim().min(2).max(200).optional(),
  bio: z.string().trim().max(2000).nullable().optional(),
  consultationFeePaise: z.number().int().min(0).max(10_000_000).optional(),
  experienceYears: z.number().int().min(0).max(70).optional(),
  languagesSpoken: z.array(z.string().trim().min(2).max(40)).max(20).optional(),
  offersOnlineConsult: z.boolean().optional(),
  clinicName: z.string().trim().max(200).nullable().optional(),
  clinicAddress: z.string().trim().max(500).nullable().optional(),
  clinicCity: z.string().trim().max(100).nullable().optional(),
  clinicState: z.string().trim().max(100).nullable().optional(),
  clinicPincode: z
    .string()
    .regex(/^\d{6}$/)
    .nullable()
    .optional(),
  clinicPhone: Phone.nullable().optional(),
  /** PNG data URL of the drawn signature (≤ 300 KB). */
  digitalSignatureUrl: z
    .string()
    .max(400_000)
    .regex(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/, 'must be a PNG data URL')
    .nullable()
    .optional(),
});

route(doctorsRouter, {
  method: 'PUT',
  path: '/me',
  summary: 'Update my profile (contact identity and registration are not editable here)',
  action: 'clinician.profile',
  resource: 'none',
  body: OwnChanges,
  response: OwnDoctor,
  handler: async ({ db, actor, body }) => {
    const { version, ...data } = body;
    const { count } = await db.doctor.updateMany({
      where: { userId: actor?.userId as string, version },
      data: { ...data, version: { increment: 1 } },
    });
    if (!count) {
      const exists = await db.doctor.count({ where: { userId: actor?.userId as string } });
      if (!exists) throw notFound('Doctor profile');
      throw conflict('STALE_VERSION', 'Your profile changed elsewhere. Reload and try again.');
    }
    const d = await db.doctor.findUniqueOrThrow({ where: { userId: actor?.userId as string }, select: ownSelect });
    const user = await db.user.findUnique({ where: { userId: actor?.userId as string }, select: { metadata: true } });
    return {
      ...d,
      hasSignature: !!d.digitalSignatureUrl,
      firstLoginCompleted: !!(user?.metadata as { firstLoginCompleted?: boolean } | null)?.firstLoginCompleted,
    };
  },
});

route(doctorsRouter, {
  method: 'POST',
  path: '/me/first-login-complete',
  summary: 'Mark my onboarding as finished',
  action: 'account.self',
  resource: 'none',
  status: 200,
  response: z.object({ ok: z.literal(true) }),
  handler: async ({ db, actor }) => {
    const user = await db.user.findUniqueOrThrow({
      where: { userId: actor?.userId as string },
      select: { metadata: true },
    });
    const metadata = {
      ...((user.metadata as Record<string, unknown> | null) ?? {}),
      firstLoginCompleted: true,
      tempPinExpiresAt: null,
    };
    await db.user.update({ where: { userId: actor?.userId as string }, data: { metadata } });
    return { ok: true as const };
  },
});

route(doctorsRouter, {
  method: 'POST',
  path: '/register',
  summary: 'Register as an independent practitioner (hospital doctors are invited by their hospital)',
  action: 'clinician.profile',
  resource: 'none',
  idempotent: true,
  body: z.strictObject({
    fullName: z.string().trim().min(2).max(200),
    email: z.email().max(254),
    phone: Phone,
    medicalCouncil: z.string().trim().min(2).max(200),
    medicalCouncilRegNo: z.string().trim().min(3).max(50),
    degree: z.string().trim().min(2).max(200),
    specialization: z.string().trim().min(2).max(200),
    experienceYears: z.number().int().min(0).max(70).default(0),
    consultationFeePaise: z.number().int().min(0).max(10_000_000),
    clinicName: z.string().trim().max(200).optional(),
    clinicAddress: z.string().trim().max(500).optional(),
    clinicCity: z.string().trim().max(100).optional(),
    clinicState: z.string().trim().max(100).optional(),
    clinicPincode: z
      .string()
      .regex(/^\d{6}$/)
      .optional(),
    clinicPhone: Phone.optional(),
    languagesSpoken: z.array(z.string().trim().min(2).max(40)).max(20).default([]),
    availableForHomeVisits: z.boolean().default(false),
  }),
  response: z.object({ id: z.string(), status: z.string(), professionType: z.string().nullable() }),
  handler: async ({ db, actor, body }) => {
    if (await db.doctor.count({ where: { userId: actor?.userId as string } }))
      throw conflict('ALREADY_REGISTERED', 'You already have a doctor profile');
    const d = await db.doctor.create({
      data: {
        ...body,
        userId: actor?.userId as string,
        // Derived from the registered qualification; an administrator verifies it (§3.7).
        professionType: professionFromDegree(body.degree),
        doctorType: 'individual',
        hospitalId: null,
        status: 'pending_admin',
      },
      select: { id: true, status: true, professionType: true },
    });
    return d;
  },
});

route(doctorsRouter, {
  method: 'GET',
  path: '/:id',
  summary: 'A doctor’s public profile',
  public: 'doctor public profile page (public fields only)',
  rateLimit: 'search',
  params: z.strictObject({ id: Id }),
  response: PublicDoctor,
  handler: async ({ db, params }) => {
    const d = await db.doctor.findFirst({ where: { id: params.id, status: 'approved' }, select: publicSelect });
    if (!d) throw notFound('Doctor');
    return d;
  },
});

route(doctorsRouter, {
  method: 'GET',
  path: '/:id/patients',
  summary: 'Patients I have seen — only those whose consent covers their demographics for me',
  action: 'clinician.records',
  resource: ['doctor', 'params.id'],
  params: z.strictObject({ id: Id }),
  paginated: true,
  rateLimit: 'search',
  response: z.array(
    z.object({
      id: z.string(),
      uniquePatientId: z.string(),
      fullName: z.string(),
      gender: z.string().nullable(),
      bloodGroup: z.string().nullable(),
      dob: z.string().nullable(),
      lastVisitAt: Iso,
    }),
  ),
  handler: async ({ db, actor, params, page: p }) => {
    if (actor?.doctorId !== params.id) throw forbidden('FORBIDDEN', 'Only your own patient list');
    const visits = await db.appointment.groupBy({
      by: ['patientId'],
      where: { doctorId: params.id, deletedAt: null },
      _max: { startsAt: true },
    });
    const allowed = await consentedPatientIds(
      db,
      actor as ActorContext,
      'DEMOGRAPHICS',
      visits.map((v) => v.patientId),
    );
    const last = new Map(visits.map((v) => [v.patientId, v._max.startsAt as Date]));
    const rows = await db.patient.findMany({
      where: { id: { in: [...allowed] }, deletedAt: null },
      orderBy: [{ fullName: 'asc' }, { id: 'asc' }],
      select: { id: true, uniquePatientId: true, fullName: true, gender: true, bloodGroup: true, dob: true },
      ...cursorArgs(p),
    });
    return page(
      rows.map((r) => ({
        ...r,
        dob: r.dob ? r.dob.toISOString().slice(0, 10) : null,
        lastVisitAt: last.get(r.id) as Date,
      })),
      p.take,
    );
  },
});
