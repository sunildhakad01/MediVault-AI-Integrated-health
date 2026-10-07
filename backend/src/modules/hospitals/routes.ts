// /api/v1/hospitals — the public directory and application flow, and the active
// hospital's own administration ("me": no hospital id in URLs; the tenant is the
// session's active hospital, checked by the policy layer).
import { z } from 'zod';
import type { Prisma, ProfessionType } from '@prisma/client';
import { guardedRouter } from '../../platform/http/policy.ts';
import { cursorArgs, DateOnly, HHMM, Id, Iso, IsoOpt, page, Phone, route } from '../../platform/http/route.ts';
import { AppError, badRequest, conflict, notFound } from '../../platform/http/errors.ts';
import { adminActorOf, recordAdmin } from '../../platform/audit/admin.ts';
import { createInvite, normaliseEmail } from '../../platform/auth/invites.ts';
import { PLATFORM_ROLES } from '../../platform/auth/policy.ts';
import { professionFromDegree } from '../../platform/authz/profession.ts';
import { notifyUser, queueInviteEmail } from '../../platform/outbox/outbox.ts';
import {
  DEFAULT_TIME_ZONE,
  hhmmToMinutes,
  isCalendarDate,
  localDayRange,
  toDateOnly,
  zonedToInstant,
} from '../../platform/time/zoned.ts';
import { appointmentSelect, appointmentView, Appointment } from '../appointments/routes.ts';
import { onboardingSelect, OnboardingProfile, profileOf, workspaceOf } from '../doctors/onboarding.ts';
import {
  DocumentOut,
  documentSelect,
  documentView,
  HOSPITAL_DOCUMENT_KINDS,
  uploadDocument,
} from '../onboarding/documents.ts';
import { MAX_UPLOAD_BYTES, sendFile } from '../../platform/files/store.ts';

export const hospitalsRouter = guardedRouter('backend/src/modules/hospitals/routes.ts');

const tenant = (actor: { activeHospitalId: string | null } | null) => actor?.activeHospitalId as string;
const PROFESSIONS = [
  'MEDICAL_PRACTITIONER',
  'DENTAL_SURGEON',
  'CLINICAL_PSYCHOLOGIST',
  'COUNSELLOR',
  'DIETITIAN',
  'PHYSIOTHERAPIST',
] as const;
const Pincode = z.string().regex(/^\d{6}$/, '6 digits');
const Gstin = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, 'invalid GSTIN');
const WorkingHours = z.record(
  z.enum(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']),
  z.strictObject({ open: z.boolean(), start: HHMM, end: HHMM }),
);

async function notifyPlatformAdmins(db: Prisma.TransactionClient, title: string, message: string, hospitalId: string) {
  const admins = await db.user.findMany({
    where: { role: { in: [...PLATFORM_ROLES] }, isActive: true },
    select: { userId: true },
    take: 200,
  });
  for (const a of admins)
    await notifyUser(db, { userId: a.userId, type: 'verification', title, message, metadata: { hospitalId } });
}

// ── public ───────────────────────────────────────────────────────────────────

const PublicHospital = z.object({
  id: z.string(),
  name: z.string(),
  hospitalType: z.string().nullable(),
  city: z.string(),
  state: z.string(),
  emergencyAvailable: z.boolean(),
  specialisations: z.array(z.string()),
  logoUrl: z.string().nullable(),
});
const publicSelect = {
  id: true,
  name: true,
  hospitalType: true,
  city: true,
  state: true,
  emergencyAvailable: true,
  specialisations: true,
  logoUrl: true,
} as const;

route(hospitalsRouter, {
  method: 'GET',
  path: '/',
  summary: 'Approved hospitals (public directory)',
  public: 'public hospital directory (approved hospitals, public fields only)',
  rateLimit: 'search',
  paginated: true,
  query: z.strictObject({ search: z.string().trim().max(100).optional(), city: z.string().trim().max(100).optional() }),
  response: z.array(PublicHospital),
  handler: async ({ db, query, page: p }) => {
    const rows = await db.hospital.findMany({
      where: {
        status: 'approved',
        deletedAt: null,
        ...(query.search && { name: { contains: query.search, mode: 'insensitive' } }),
        ...(query.city && { city: { contains: query.city, mode: 'insensitive' } }),
      },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      select: publicSelect,
      ...cursorArgs(p),
    });
    return page(rows, p.take);
  },
});

const Application = z.strictObject({
  name: z.string().trim().min(3).max(200),
  hospitalType: z.string().trim().min(2).max(100),
  addressLine1: z.string().trim().min(3).max(300),
  addressLine2: z.string().trim().max(300).optional(),
  city: z.string().trim().min(2).max(100),
  state: z.string().trim().min(2).max(100),
  pincode: Pincode,
  phone: Phone,
  altPhone: Phone.optional(),
  emergencyPhone: Phone.optional(),
  email: z.email().max(254),
  website: z.url().max(300).optional(),
  registrationNumber: z.string().trim().min(3).max(64),
  licenseNumber: z.string().trim().max(64).optional(),
  gstin: Gstin.optional(),
  yearEstablished: z.number().int().min(1800).max(new Date().getFullYear()).optional(),
  numberOfBeds: z.number().int().min(0).max(10_000).optional(),
  landmark: z.string().trim().max(200).optional(),
  googleMapsLink: z.url().max(500).optional(),
  workingHours: WorkingHours.optional(),
  emergencyAvailable: z.boolean().default(false),
  specialisations: z.array(z.string().trim().min(2).max(100)).max(50).default([]),
  adminName: z.string().trim().min(2).max(200),
  adminEmail: z.email().max(254),
  adminPhone: Phone,
});

route(hospitalsRouter, {
  method: 'POST',
  path: '/applications',
  summary: 'Apply to join (creates a pending hospital and an invitation for its administrator)',
  public: 'hospital application form (creates a pending hospital and an admin invitation)',
  rateLimit: 'auth',
  body: Application,
  response: z.object({ id: z.string(), name: z.string(), status: z.string() }),
  handler: async ({ db, body }) => {
    const adminEmail = normaliseEmail(body.adminEmail);
    const [regNo, hospEmail, userEmail, userPhone] = await Promise.all([
      db.hospital.count({ where: { registrationNumber: body.registrationNumber } }),
      db.hospital.count({ where: { email: body.email } }),
      db.user.count({ where: { email: adminEmail } }),
      db.user.count({ where: { mobile: body.adminPhone } }),
    ]);
    if (regNo) throw conflict('ALREADY_REGISTERED', 'A hospital with this registration number already exists');
    if (hospEmail) throw conflict('EMAIL_IN_USE', 'A hospital with this e-mail already exists');
    if (userEmail || userPhone)
      throw conflict('ADMIN_IN_USE', 'An account with this administrator e-mail or phone already exists');
    const hospital = await db.hospital.create({
      data: { ...body, adminEmail, workingHours: body.workingHours ?? {}, status: 'pending', submittedAt: new Date() },
      select: { id: true, name: true, status: true },
    });
    // The applicant becomes the administrator through the invitation; the role is
    // effective only once a platform administrator approves the hospital.
    const invite = await createInvite(db, {
      email: adminEmail,
      role: 'hospital_admin',
      hospitalId: hospital.id,
      invitedBy: null,
      source: 'hospital_application',
      fullName: body.adminName,
    });
    await queueInviteEmail(db, invite.token, adminEmail, 'hospital_admin', hospital.id);
    await notifyPlatformAdmins(
      db,
      'New hospital application',
      `${hospital.name} applied to join. Ref: ${hospital.id}`,
      hospital.id,
    );
    return hospital;
  },
});

// An independent (solo) practice (decision 2026-10-06): the doctor applies with their practice;
// the practice is a tenant of kind INDEPENDENT_PRACTICE owned by that doctor. Both stay pending
// until a platform administrator approves the practice, which also verifies the doctor.
const PracticeApplication = z.strictObject({
  practiceName: z.string().trim().min(3).max(200),
  addressLine1: z.string().trim().min(3).max(300),
  addressLine2: z.string().trim().max(300).optional(),
  city: z.string().trim().min(2).max(100),
  state: z.string().trim().min(2).max(100),
  pincode: Pincode,
  practicePhone: Phone,
  /** Clinical-establishment registration, where the state requires one. */
  establishmentRegistrationNumber: z.string().trim().min(3).max(64).optional(),
  workingHours: WorkingHours.optional(),
  fullName: z.string().trim().min(2).max(200),
  email: z.email().max(254),
  phone: Phone,
  medicalCouncil: z.string().trim().min(2).max(200),
  medicalCouncilRegNo: z.string().trim().min(3).max(50),
  degree: z.string().trim().min(2).max(200),
  specialization: z.string().trim().min(2).max(200),
  experienceYears: z.number().int().min(0).max(70).default(0),
  consultationFeePaise: z.number().int().min(0).max(10_000_000),
  languagesSpoken: z.array(z.string().trim().min(2).max(40)).max(20).default([]),
  /** The applicant confirms the details and that their registration is current. */
  declaration: z.literal(true),
});

route(hospitalsRouter, {
  method: 'POST',
  path: '/practice-applications',
  summary: 'Register an independent practice (pending platform approval; the doctor is invited by e-mail)',
  public: 'independent practice application form (creates a pending practice, doctor and invitation)',
  rateLimit: 'auth',
  body: PracticeApplication,
  response: z.object({ id: z.string(), name: z.string(), status: z.string() }),
  handler: async ({ db, body }) => {
    const email = normaliseEmail(body.email);
    const regNo = body.establishmentRegistrationNumber ?? null;
    const [userEmail, userPhone, practiceEmail, doctorEmail, establishment, council] = await Promise.all([
      db.user.count({ where: { email } }),
      db.user.count({ where: { mobile: body.phone } }),
      db.hospital.count({ where: { email } }),
      db.doctor.count({ where: { OR: [{ email }, { phone: body.phone }] } }),
      regNo ? db.hospital.count({ where: { registrationNumber: regNo } }) : 0,
      db.doctor.count({
        where: {
          medicalCouncilRegNo: { equals: body.medicalCouncilRegNo, mode: 'insensitive' },
          medicalCouncil: { equals: body.medicalCouncil, mode: 'insensitive' },
          status: { not: 'rejected' },
        },
      }),
    ]);
    if (userEmail || userPhone || practiceEmail || doctorEmail)
      throw conflict('ACCOUNT_EXISTS', 'An account with this e-mail or phone already exists');
    if (establishment) throw conflict('ALREADY_REGISTERED', 'An establishment with this registration number exists');
    if (council) throw conflict('ALREADY_REGISTERED', 'A doctor with this council registration is already registered');

    const doctor = await db.doctor.create({
      data: {
        fullName: body.fullName,
        email,
        phone: body.phone,
        medicalCouncil: body.medicalCouncil,
        medicalCouncilRegNo: body.medicalCouncilRegNo,
        degree: body.degree,
        specialization: body.specialization,
        experienceYears: body.experienceYears,
        consultationFeePaise: body.consultationFeePaise,
        languagesSpoken: body.languagesSpoken,
        clinicName: body.practiceName,
        clinicAddress: [body.addressLine1, body.addressLine2].filter(Boolean).join(', '),
        clinicCity: body.city,
        clinicState: body.state,
        clinicPincode: body.pincode,
        clinicPhone: body.practicePhone,
        // Derived from the registered qualification; the platform verifies it (section 3.7).
        professionType: professionFromDegree(body.degree),
        doctorType: 'individual',
        status: 'pending_admin',
        isActive: false,
      },
      select: { id: true },
    });
    const practice = await db.hospital.create({
      data: {
        kind: 'INDEPENDENT_PRACTICE',
        ownerDoctorId: doctor.id,
        name: body.practiceName,
        hospitalType: 'Independent practice',
        addressLine1: body.addressLine1,
        addressLine2: body.addressLine2 ?? null,
        city: body.city,
        state: body.state,
        pincode: body.pincode,
        phone: body.practicePhone,
        email,
        registrationNumber: regNo,
        workingHours: body.workingHours ?? {},
        specialisations: [body.specialization],
        adminName: body.fullName,
        adminEmail: email,
        adminPhone: body.phone,
        status: 'pending',
        submittedAt: new Date(),
      },
      select: { id: true, name: true, status: true },
    });
    await db.doctor.update({ where: { id: doctor.id }, data: { hospitalId: practice.id } });
    // The doctor sets up their account through the invitation now; clinical work at the
    // practice is possible only once a platform administrator approves it.
    const invite = await createInvite(db, {
      email,
      role: 'doctor',
      hospitalId: practice.id,
      invitedBy: null,
      source: 'practice_application',
      fullName: body.fullName,
    });
    await queueInviteEmail(db, invite.token, email, 'doctor', practice.id);
    await notifyPlatformAdmins(
      db,
      'New independent practice application',
      `${practice.name} (Dr. ${body.fullName}) applied to join. Ref: ${practice.id}`,
      practice.id,
    );
    return practice;
  },
});

route(hospitalsRouter, {
  method: 'GET',
  path: '/applications/:id',
  summary: 'Application status by reference id (name and status only)',
  public: 'application status lookup by reference id (name and status only)',
  rateLimit: 'search',
  params: z.strictObject({ id: Id }),
  response: z.object({
    id: z.string(),
    name: z.string(),
    status: z.string(),
    rejectionReason: z.string().nullable(),
    suspensionReason: z.string().nullable(),
    submittedAt: IsoOpt,
    verifiedAt: IsoOpt,
  }),
  handler: async ({ db, params }) => {
    const h = await db.hospital.findUnique({
      where: { id: params.id },
      select: {
        id: true,
        name: true,
        status: true,
        rejectionReason: true,
        suspensionReason: true,
        submittedAt: true,
        verifiedAt: true,
      },
    });
    if (!h) throw notFound('Application');
    return h;
  },
});

// ── the active hospital: profile ─────────────────────────────────────────────

const Profile = z.object({
  id: z.string(),
  name: z.string(),
  hospitalType: z.string().nullable(),
  addressLine1: z.string(),
  addressLine2: z.string().nullable(),
  city: z.string(),
  state: z.string(),
  pincode: z.string(),
  phone: z.string(),
  altPhone: z.string().nullable(),
  emergencyPhone: z.string().nullable(),
  email: z.string(),
  website: z.string().nullable(),
  registrationNumber: z.string().nullable(),
  licenseNumber: z.string().nullable(),
  gstin: z.string().nullable(),
  yearEstablished: z.number().int().nullable(),
  numberOfBeds: z.number().int().nullable(),
  landmark: z.string().nullable(),
  googleMapsLink: z.string().nullable(),
  workingHours: z.unknown().nullable(),
  emergencyAvailable: z.boolean(),
  specialisations: z.array(z.string()),
  status: z.string(),
  rejectionReason: z.string().nullable(),
  adminName: z.string().nullable(),
  timeZone: z.string(),
  kind: z.enum(['HOSPITAL', 'INDEPENDENT_PRACTICE']),
  version: z.number().int(),
});
const profileSelect = Object.fromEntries(Object.keys(Profile.shape).map((k) => [k, true])) as Record<
  keyof typeof Profile.shape,
  true
>;

route(hospitalsRouter, {
  method: 'GET',
  path: '/me',
  summary: 'My hospital’s profile',
  action: 'hospital.read',
  resource: 'tenant',
  response: Profile,
  handler: ({ db, actor }) => db.hospital.findUniqueOrThrow({ where: { id: tenant(actor) }, select: profileSelect }),
});

const Editable = z.strictObject({
  version: z.number().int().min(1),
  addressLine2: z.string().trim().max(300).nullable().optional(),
  altPhone: Phone.nullable().optional(),
  emergencyPhone: Phone.nullable().optional(),
  website: z.url().max(300).nullable().optional(),
  gstin: Gstin.nullable().optional(),
  numberOfBeds: z.number().int().min(0).max(10_000).nullable().optional(),
  landmark: z.string().trim().max(200).nullable().optional(),
  googleMapsLink: z.url().max(500).nullable().optional(),
  workingHours: WorkingHours.optional(),
  emergencyAvailable: z.boolean().optional(),
  specialisations: z.array(z.string().trim().min(2).max(100)).max(50).optional(),
});

route(hospitalsRouter, {
  method: 'PUT',
  path: '/me',
  summary: 'Update operational details (identity fields change only through resubmission or the platform)',
  action: 'hospital.write',
  resource: 'tenant',
  body: Editable,
  response: Profile,
  handler: async ({ db, actor, req, body }) => {
    const { version, ...data } = body;
    const before = await db.hospital.findUniqueOrThrow({ where: { id: tenant(actor) }, select: profileSelect });
    const { count } = await db.hospital.updateMany({
      where: { id: tenant(actor), version },
      data: { ...data, version: { increment: 1 } },
    });
    if (!count) throw conflict('STALE_VERSION', 'The profile changed elsewhere. Reload and try again.');
    const after = await db.hospital.findUniqueOrThrow({ where: { id: tenant(actor) }, select: profileSelect });
    await recordAdmin(db, adminActorOf(req), {
      action: 'hospital.update',
      targetType: 'hospital',
      targetId: after.id,
      before,
      after,
    });
    return after;
  },
});

route(hospitalsRouter, {
  method: 'POST',
  path: '/me/resubmit',
  summary: 'Correct and resubmit a rejected application',
  action: 'hospital.resubmit',
  resource: 'tenant',
  body: Application.omit({ adminName: true, adminEmail: true, adminPhone: true, registrationNumber: true }).partial(),
  status: 200,
  response: z.object({ id: z.string(), status: z.string() }),
  handler: async ({ db, actor, body }) => {
    const { count } = await db.hospital.updateMany({
      where: { id: tenant(actor), status: 'rejected' },
      data: { ...body, status: 'pending', rejectionReason: null, submittedAt: new Date(), version: { increment: 1 } },
    });
    if (!count) throw conflict('NOT_REJECTED', 'Only a rejected application can be resubmitted');
    const h = await db.hospital.findUniqueOrThrow({
      where: { id: tenant(actor) },
      select: { id: true, name: true, status: true, ownerDoctorId: true },
    });
    // A practice's owning doctor returns to verification with it.
    if (h.ownerDoctorId)
      await db.doctor.updateMany({
        where: { id: h.ownerDoctorId, status: 'rejected' },
        data: { status: 'pending_admin', rejectionReason: null, version: { increment: 1 } },
      });
    await notifyPlatformAdmins(db, 'Hospital resubmitted', `${h.name} resubmitted its application. Ref: ${h.id}`, h.id);
    return { id: h.id, status: h.status };
  },
});

// ── doctors ──────────────────────────────────────────────────────────────────

const HospitalDoctor = z.object({
  id: z.string(),
  fullName: z.string(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  specialization: z.string().nullable(),
  degree: z.string().nullable(),
  professionType: z.string().nullable(),
  department: z.string().nullable(),
  designation: z.string().nullable(),
  consultationFeePaise: z.number().int().nullable(),
  experienceYears: z.number().int().nullable(),
  status: z.string(),
  rejectionReason: z.string().nullable(),
  hasAccount: z.boolean(),
  createdAt: Iso,
  version: z.number().int(),
});
const doctorSelect = {
  id: true,
  fullName: true,
  email: true,
  phone: true,
  specialization: true,
  degree: true,
  professionType: true,
  department: true,
  designation: true,
  consultationFeePaise: true,
  experienceYears: true,
  status: true,
  rejectionReason: true,
  userId: true,
  createdAt: true,
  version: true,
} as const satisfies Prisma.DoctorSelect;
const doctorView = ({ userId, ...d }: Prisma.DoctorGetPayload<{ select: typeof doctorSelect }>) => ({
  ...d,
  hasAccount: !!userId,
});
const DoctorParams = z.strictObject({ doctorId: Id });
const onDoctor = (action: 'hospital.read' | 'clinician.manage' | 'clinician.verify' | 'clinician.review') =>
  ({ action, resource: ['doctor', 'params.doctorId'] }) as { action: typeof action; resource: ['doctor', string] };

async function ownDoctor(db: Prisma.TransactionClient, doctorId: string, hospitalId: string) {
  const d = await db.doctor.findFirst({ where: { id: doctorId, hospitalId }, select: doctorSelect });
  if (!d) throw notFound('Doctor');
  return d;
}

route(hospitalsRouter, {
  method: 'GET',
  path: '/me/doctors',
  summary: 'Doctors of my hospital',
  action: 'hospital.read',
  resource: 'tenant',
  paginated: true,
  query: z.strictObject({
    status: z.enum(['pending_hospital', 'pending_admin', 'approved', 'rejected', 'inactive', 'suspended']).optional(),
    department: z.string().trim().max(100).optional(),
    search: z.string().trim().max(100).optional(),
  }),
  response: z.array(HospitalDoctor),
  handler: async ({ db, actor, query, page: p }) => {
    const rows = await db.doctor.findMany({
      where: {
        hospitalId: tenant(actor),
        ...(query.status && { status: query.status }),
        ...(query.department && { department: query.department }),
        ...(query.search && {
          OR: [
            { fullName: { contains: query.search, mode: 'insensitive' } },
            { specialization: { contains: query.search, mode: 'insensitive' } },
          ],
        }),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: doctorSelect,
      ...cursorArgs(p),
    });
    return page(rows.map(doctorView), p.take);
  },
});

route(hospitalsRouter, {
  method: 'GET',
  path: '/me/doctors/:doctorId',
  summary: 'One doctor of my hospital, with appointment counts',
  ...onDoctor('hospital.read'),
  params: DoctorParams,
  response: HospitalDoctor.extend({
    stats: z.object({ totalAppointments: z.number().int(), appointmentsThisMonth: z.number().int() }),
  }),
  handler: async ({ db, actor, params }) => {
    const d = await ownDoctor(db, params.doctorId, tenant(actor));
    const monthStart = new Date(Date.now() + 5.5 * 3_600_000);
    const startOfMonth = new Date(Date.UTC(monthStart.getUTCFullYear(), monthStart.getUTCMonth(), 1) - 5.5 * 3_600_000);
    const [totalAppointments, appointmentsThisMonth] = await Promise.all([
      db.appointment.count({ where: { doctorId: d.id, hospitalId: tenant(actor) } }),
      db.appointment.count({ where: { doctorId: d.id, hospitalId: tenant(actor), startsAt: { gte: startOfMonth } } }),
    ]);
    return { ...doctorView(d), stats: { totalAppointments, appointmentsThisMonth } };
  },
});

route(hospitalsRouter, {
  method: 'POST',
  path: '/me/doctors',
  summary:
    'Register a doctor at my hospital and send their sign-in invitation (pending until they complete onboarding and you verify it)',
  action: 'clinician.manage',
  resource: 'tenant',
  idempotent: true,
  body: z.strictObject({
    fullName: z.string().trim().min(2).max(200),
    email: z.email().max(254),
    phone: Phone,
    gender: z.enum(['Male', 'Female', 'Other', 'Prefer not to say']).optional(),
    dateOfBirth: DateOnly.optional(),
    joiningDate: DateOnly.optional(),
    medicalCouncil: z.string().trim().min(2).max(200),
    medicalCouncilRegNo: z.string().trim().min(3).max(50),
    degree: z.string().trim().min(2).max(200),
    /** Set explicitly by the hospital (§3.7); derived from the degree when omitted. */
    professionType: z.enum(PROFESSIONS).optional(),
    specialization: z.string().trim().min(2).max(200),
    experienceYears: z.number().int().min(0).max(70).default(0),
    consultationFeePaise: z.number().int().min(0).max(10_000_000),
    languagesSpoken: z.array(z.string().trim().min(2).max(40)).max(20).default([]),
    bio: z.string().trim().max(2000).optional(),
    department: z.string().trim().min(2).max(100),
    designation: z.string().trim().min(2).max(100).default('Consultant'),
  }),
  response: HospitalDoctor.extend({ inviteExpiresAt: Iso }),
  handler: async ({ db, actor, req, body }) => {
    const hospitalId = tenant(actor);
    const email = normaliseEmail(body.email);
    const [eDoc, pDoc, eUser, pUser, regNo] = await Promise.all([
      db.doctor.count({ where: { email } }),
      db.doctor.count({ where: { phone: body.phone } }),
      db.user.count({ where: { email } }),
      db.user.count({ where: { mobile: body.phone } }),
      db.doctor.count({
        where: { medicalCouncilRegNo: body.medicalCouncilRegNo, medicalCouncil: body.medicalCouncil },
      }),
    ]);
    if (eDoc || pDoc)
      throw conflict('DOCTOR_EXISTS', 'A doctor with this e-mail or phone exists — invite them instead');
    if (eUser || pUser) throw conflict('ACCOUNT_EXISTS', 'An account with this e-mail or phone exists');
    if (regNo) throw conflict('REGISTRATION_IN_USE', 'This council registration number is already registered');
    const professionType = (body.professionType ?? professionFromDegree(body.degree)) as ProfessionType | null;
    const d = await db.doctor.create({
      data: {
        ...body,
        email,
        professionType,
        dateOfBirth: body.dateOfBirth ? toDateOnly(body.dateOfBirth) : null,
        joiningDate: body.joiningDate ? toDateOnly(body.joiningDate) : null,
        userId: null,
        doctorType: 'hospital',
        hospitalId,
        // Pending until the doctor completes onboarding and the hospital verifies it (§7.0.1).
        status: 'pending_hospital',
        accountCreatedBy: 'hospital_direct',
      },
      select: doctorSelect,
    });
    const invite = await createInvite(db, {
      email,
      role: 'doctor',
      hospitalId,
      invitedBy: actor?.userId as string,
      fullName: body.fullName,
    });
    await queueInviteEmail(db, invite.token, email, 'doctor', hospitalId);
    await recordAdmin(db, adminActorOf(req), {
      action: 'doctor.register',
      targetType: 'doctor',
      targetId: d.id,
      after: { fullName: d.fullName, professionType, department: d.department },
    });
    return { ...doctorView(d), inviteExpiresAt: invite.expiresAt };
  },
});

route(hospitalsRouter, {
  method: 'PUT',
  path: '/me/doctors/:doctorId/settings',
  summary: 'Department, designation, fee and profession type of a doctor here',
  ...onDoctor('clinician.manage'),
  params: DoctorParams,
  body: z.strictObject({
    version: z.number().int().min(1),
    department: z.string().trim().min(2).max(100).optional(),
    designation: z.string().trim().min(2).max(100).optional(),
    consultationFeePaise: z.number().int().min(0).max(10_000_000).optional(),
    professionType: z.enum(PROFESSIONS).optional(),
  }),
  response: HospitalDoctor,
  handler: async ({ db, actor, req, params, body }) => {
    const before = await ownDoctor(db, params.doctorId, tenant(actor));
    const { version, ...data } = body;
    const { count } = await db.doctor.updateMany({
      where: { id: before.id, hospitalId: tenant(actor), version },
      data: { ...data, version: { increment: 1 } },
    });
    if (!count) throw conflict('STALE_VERSION', 'This doctor changed elsewhere. Reload and try again.');
    const after = await ownDoctor(db, before.id, tenant(actor));
    await recordAdmin(db, adminActorOf(req), {
      action: 'doctor.settings',
      targetType: 'doctor',
      targetId: before.id,
      before: doctorView(before),
      after: doctorView(after),
    });
    return doctorView(after);
  },
});

route(hospitalsRouter, {
  method: 'POST',
  path: '/me/doctors/:doctorId/verify',
  summary: 'Approve or reject a doctor’s affiliation (reason required to reject)',
  ...onDoctor('clinician.verify'),
  params: DoctorParams,
  body: z.strictObject({
    decision: z.enum(['approve', 'reject']),
    reason: z.string().trim().min(5).max(1000).optional(),
  }),
  status: 200,
  response: HospitalDoctor,
  handler: async ({ db, actor, req, params, body }) => {
    if (body.decision === 'reject' && !body.reason) throw badRequest('Give the reason for rejecting');
    const status = body.decision === 'approve' ? 'approved' : 'rejected';
    if (body.decision === 'approve') {
      const pending = await db.doctor.findFirst({
        where: { id: params.doctorId, hospitalId: tenant(actor) },
        select: { onboardingSubmittedAt: true, specialization: true, professionType: true },
      });
      if (!pending) throw notFound('Doctor');
      if (!pending.onboardingSubmittedAt)
        throw conflict('ONBOARDING_INCOMPLETE', 'The doctor has not submitted their onboarding yet');
      // §7.0.1 consistency: the specialty's workspace must accept the registered profession.
      const ws = await workspaceOf(db, pending);
      if (ws.problem) throw conflict('PROFESSION_WORKSPACE_MISMATCH', ws.problem, { workspace: ws.workspace });
    }
    const { count } = await db.doctor.updateMany({
      where: { id: params.doctorId, hospitalId: tenant(actor), status: 'pending_hospital' },
      data: {
        status,
        verifiedBy: 'hospital',
        verifiedById: tenant(actor),
        verifiedAt: new Date(),
        rejectionReason: body.reason ?? null,
        version: { increment: 1 },
      },
    });
    if (!count) throw conflict('NOT_PENDING', 'This doctor is not awaiting the hospital’s verification');
    const d = await ownDoctor(db, params.doctorId, tenant(actor));
    if (d.userId)
      await notifyUser(
        db,
        {
          userId: d.userId,
          type: 'verification',
          title: `Affiliation ${status}`,
          message: body.reason ? `Reason: ${body.reason}` : 'Your affiliation was approved.',
          email: { subject: `Affiliation ${status}` },
        },
        tenant(actor),
      );
    await recordAdmin(db, adminActorOf(req), {
      action: `doctor.${body.decision}`,
      targetType: 'doctor',
      targetId: d.id,
      after: { status },
      reason: body.reason ?? null,
    });
    return doctorView(d);
  },
});

const ReviewOut = z.object({
  id: z.string(),
  status: z.string(),
  submittedAt: IsoOpt,
  rejectionReason: z.string().nullable(),
  profile: OnboardingProfile,
  workspace: z.object({
    workspace: z.string(),
    label: z.string(),
    mapped: z.boolean(),
    problem: z.string().nullable(),
  }),
  hasSignature: z.boolean(),
  documents: z.array(DocumentOut),
});

route(hospitalsRouter, {
  method: 'GET',
  path: '/me/doctors/:doctorId/onboarding',
  summary: 'A doctor’s submitted onboarding for verification: profile, the workspace their specialty opens, documents',
  ...onDoctor('clinician.review'),
  params: DoctorParams,
  response: ReviewOut,
  handler: async ({ db, actor, params }) => {
    const d = await db.doctor.findFirst({
      where: { id: params.doctorId, hospitalId: tenant(actor) },
      select: onboardingSelect,
    });
    if (!d) throw notFound('Doctor');
    return {
      id: d.id,
      status: d.status,
      submittedAt: d.onboardingSubmittedAt,
      rejectionReason: d.rejectionReason,
      profile: profileOf(d),
      workspace: await workspaceOf(db, d),
      hasSignature: !!(d.signatureFileId || d.digitalSignatureUrl),
      documents: d.applicationDocuments.map(documentView),
    };
  },
});

route(hospitalsRouter, {
  method: 'GET',
  path: '/me/doctors/:doctorId/documents/:documentId/file',
  summary: 'A document a doctor uploaded for verification (download audited)',
  ...onDoctor('clinician.review'),
  params: DoctorParams.extend({ documentId: z.uuid() }),
  audit: 'DOWNLOAD',
  raw: true,
  response: z.unknown(),
  handler: async ({ db, res, actor, params }) => {
    const doc = await db.applicationDocument.findFirst({
      where: { id: params.documentId, doctorId: params.doctorId, hospitalId: tenant(actor) },
      select: { fileId: true },
    });
    if (!doc) throw notFound('Document');
    await sendFile(res, db, doc.fileId, { disposition: 'attachment' });
  },
});

// ── the hospital's own application documents (N-32) ─────────────────────────

route(hospitalsRouter, {
  method: 'GET',
  path: '/me/documents',
  summary: 'Documents filed with my hospital’s application (also while it is pending)',
  action: 'hospital.read',
  resource: 'tenant',
  response: z.array(DocumentOut),
  handler: async ({ db, actor }) =>
    (
      await db.applicationDocument.findMany({
        where: { hospitalId: tenant(actor), ownerType: 'HOSPITAL', withdrawnAt: null },
        orderBy: { createdAt: 'asc' },
        select: documentSelect,
      })
    ).map(documentView),
});

route(hospitalsRouter, {
  method: 'POST',
  path: '/me/documents',
  summary: 'File a document with my hospital’s application (PDF or image; stored encrypted; reviewed by the platform)',
  action: 'hospital.resubmit',
  resource: 'tenant',
  upload: { field: 'file', maxBytes: MAX_UPLOAD_BYTES },
  rateLimit: 'upload',
  body: z.strictObject({ kind: z.enum(HOSPITAL_DOCUMENT_KINDS) }),
  response: DocumentOut,
  handler: async ({ db, actor, body, file }) => {
    if (!file) throw badRequest('Attach the document as the "file" field');
    const doc = await uploadDocument(db, {
      hospitalId: tenant(actor),
      doctorId: null,
      kind: body.kind,
      file,
      uploadedBy: actor?.userId as string,
    });
    return documentView(doc);
  },
});

route(hospitalsRouter, {
  method: 'POST',
  path: '/me/documents/:documentId/withdraw',
  summary: 'Withdraw a document filed in error (kept, marked withdrawn)',
  action: 'hospital.resubmit',
  resource: 'tenant',
  params: z.strictObject({ documentId: z.uuid() }),
  body: z.strictObject({ version: z.number().int().min(1) }),
  status: 200,
  response: DocumentOut,
  handler: async ({ db, actor, params, body }) => {
    const { count } = await db.applicationDocument.updateMany({
      where: {
        id: params.documentId,
        hospitalId: tenant(actor),
        ownerType: 'HOSPITAL',
        version: body.version,
        withdrawnAt: null,
      },
      data: { withdrawnAt: new Date(), withdrawnBy: actor?.userId as string, version: { increment: 1 } },
    });
    if (!count) throw conflict('STALE_VERSION', 'This document changed or was withdrawn. Reload and try again.');
    return documentView(
      await db.applicationDocument.findUniqueOrThrow({ where: { id: params.documentId }, select: documentSelect }),
    );
  },
});

route(hospitalsRouter, {
  method: 'GET',
  path: '/me/documents/:documentId/file',
  summary: 'A document filed with my hospital’s application',
  action: 'hospital.read',
  resource: 'tenant',
  params: z.strictObject({ documentId: z.uuid() }),
  raw: true,
  response: z.unknown(),
  handler: async ({ db, res, actor, params }) => {
    const doc = await db.applicationDocument.findFirst({
      where: { id: params.documentId, hospitalId: tenant(actor), ownerType: 'HOSPITAL' },
      select: { fileId: true },
    });
    if (!doc) throw notFound('Document');
    await sendFile(res, db, doc.fileId, { disposition: 'inline' });
  },
});

route(hospitalsRouter, {
  method: 'POST',
  path: '/me/doctors/:doctorId/status',
  summary: 'Suspend or reinstate a doctor at my hospital (reason required to suspend; signs them out)',
  ...onDoctor('clinician.manage'),
  params: DoctorParams,
  body: z.strictObject({ active: z.boolean(), reason: z.string().trim().min(5).max(1000).optional() }),
  status: 200,
  response: HospitalDoctor,
  handler: async ({ db, actor, req, params, body }) => {
    if (!body.active && !body.reason) throw badRequest('Give the reason for suspending');
    const from = body.active ? 'suspended' : 'approved';
    const to = body.active ? 'approved' : 'suspended';
    const { count } = await db.doctor.updateMany({
      where: { id: params.doctorId, hospitalId: tenant(actor), status: from },
      data: { status: to, version: { increment: 1 } },
    });
    if (!count)
      throw conflict(
        'STATUS_CHANGED',
        body.active ? 'The doctor is not suspended' : 'Only an approved doctor can be suspended',
      );
    const d = await ownDoctor(db, params.doctorId, tenant(actor));
    if (d.userId) {
      await db.hospitalMembership.updateMany({
        where: { userId: d.userId, hospitalId: tenant(actor) },
        data: body.active ? { status: 'ACTIVE', endedAt: null } : { status: 'SUSPENDED' },
      });
      if (!body.active) {
        const { revokeAllForUser } = await import('../../platform/auth/sessions.ts');
        await revokeAllForUser(db, d.userId, 'doctor_suspended');
      }
    }
    await recordAdmin(db, adminActorOf(req), {
      action: body.active ? 'doctor.reinstate' : 'doctor.suspend',
      targetType: 'doctor',
      targetId: d.id,
      after: { status: to },
      reason: body.reason ?? null,
    });
    return doctorView(d);
  },
});

route(hospitalsRouter, {
  method: 'POST',
  path: '/me/doctors/:doctorId/resend-invite',
  summary: 'Send a fresh sign-in invitation to a registered doctor who has no account yet',
  ...onDoctor('clinician.manage'),
  params: DoctorParams,
  status: 200,
  response: z.object({ inviteExpiresAt: Iso }),
  handler: async ({ db, actor, params }) => {
    const d = await ownDoctor(db, params.doctorId, tenant(actor));
    if (d.userId) throw conflict('ACCOUNT_EXISTS', 'This doctor already has an account');
    if (!d.email) throw badRequest('The doctor has no e-mail address');
    const invite = await createInvite(db, {
      email: d.email,
      role: 'doctor',
      hospitalId: tenant(actor),
      invitedBy: actor?.userId as string,
      fullName: d.fullName,
    });
    await queueInviteEmail(db, invite.token, d.email, 'doctor', tenant(actor));
    return { inviteExpiresAt: invite.expiresAt };
  },
});

// ── doctor invitations (doctors who may already be on MediVault) ─────────────

const DoctorInvite = z.object({
  id: z.string(),
  fullName: z.string(),
  email: z.string(),
  phone: z.string(),
  department: z.string().nullable(),
  designation: z.string().nullable(),
  consultationFeePaise: z.number().int().nullable(),
  status: z.string(),
  expiresAt: Iso,
  createdAt: Iso,
});
const inviteSelect = {
  id: true,
  fullName: true,
  email: true,
  phone: true,
  department: true,
  designation: true,
  consultationFeePaise: true,
  status: true,
  expiresAt: true,
  createdAt: true,
} as const;
const InviteParams = z.strictObject({ inviteId: Id });
const onInvite = { action: 'clinician.manage', resource: ['doctor_invite', 'params.inviteId'] } as {
  action: 'clinician.manage';
  resource: ['doctor_invite', string];
};

route(hospitalsRouter, {
  method: 'GET',
  path: '/me/doctor-invites',
  summary: 'Doctor invitations sent by my hospital (expired ones shown as expired)',
  action: 'staff.read',
  resource: 'tenant',
  paginated: true,
  response: z.array(DoctorInvite),
  handler: async ({ db, actor, page: p }) => {
    const rows = await db.doctorInvite.findMany({
      where: { hospitalId: tenant(actor), deletedAt: null },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: inviteSelect,
      ...cursorArgs(p),
    });
    const now = new Date();
    return page(
      rows.map((r) => (r.status === 'pending' && r.expiresAt < now ? { ...r, status: 'expired' } : r)),
      p.take,
    );
  },
});

route(hospitalsRouter, {
  method: 'POST',
  path: '/me/doctor-invites',
  summary: 'Invite a doctor to join my hospital',
  action: 'clinician.manage',
  resource: 'tenant',
  idempotent: true,
  body: z.strictObject({
    fullName: z.string().trim().min(2).max(200),
    email: z.email().max(254),
    phone: Phone,
    department: z.string().trim().min(2).max(100),
    designation: z.string().trim().min(2).max(100),
    consultationFeePaise: z.number().int().min(0).max(10_000_000),
    message: z.string().trim().max(1000).optional(),
  }),
  response: DoctorInvite,
  handler: async ({ db, actor, body }) => {
    const hospitalId = tenant(actor);
    const email = normaliseEmail(body.email);
    if (await db.doctor.count({ where: { email, hospitalId } }))
      throw conflict('ALREADY_HERE', 'This doctor is already at your hospital');
    if (await db.doctor.count({ where: { email, hospitalId: { not: hospitalId }, doctorType: 'hospital' } }))
      throw conflict('OTHER_HOSPITAL', 'This doctor is registered with another hospital');
    await db.doctorInvite.updateMany({
      where: { hospitalId, email, status: 'pending' },
      data: { status: 'cancelled' },
    });
    const offer = await db.doctorInvite.create({
      data: {
        ...body,
        email,
        hospitalId,
        message: body.message ?? null,
        expiresAt: new Date(Date.now() + 72 * 3_600_000),
      },
      select: inviteSelect,
    });
    const invite = await createInvite(db, {
      email,
      role: 'doctor',
      hospitalId,
      invitedBy: actor?.userId as string,
      fullName: body.fullName,
    });
    await queueInviteEmail(db, invite.token, email, 'doctor', hospitalId);
    return offer;
  },
});

route(hospitalsRouter, {
  method: 'POST',
  path: '/me/doctor-invites/:inviteId/cancel',
  summary: 'Cancel a pending invitation',
  ...onInvite,
  params: InviteParams,
  status: 200,
  response: DoctorInvite,
  handler: async ({ db, actor, params }) => {
    const { count } = await db.doctorInvite.updateMany({
      where: { id: params.inviteId, hospitalId: tenant(actor), status: 'pending' },
      data: { status: 'cancelled', version: { increment: 1 } },
    });
    if (!count) throw conflict('NOT_PENDING', 'Only a pending invitation can be cancelled');
    return db.doctorInvite.findUniqueOrThrow({ where: { id: params.inviteId }, select: inviteSelect });
  },
});

route(hospitalsRouter, {
  method: 'POST',
  path: '/me/doctor-invites/:inviteId/resend',
  summary: 'Resend an invitation (a new 72-hour link; the old one stops working)',
  ...onInvite,
  params: InviteParams,
  status: 200,
  response: DoctorInvite,
  handler: async ({ db, actor, params }) => {
    const hospitalId = tenant(actor);
    const offer = await db.doctorInvite.findFirst({
      where: { id: params.inviteId, hospitalId, status: { in: ['pending', 'expired'] } },
    });
    if (!offer) throw conflict('NOT_PENDING', 'Only a pending or expired invitation can be resent');
    await db.doctorInvite.update({
      where: { id: offer.id },
      data: { status: 'pending', expiresAt: new Date(Date.now() + 72 * 3_600_000), version: { increment: 1 } },
    });
    const invite = await createInvite(db, {
      email: offer.email,
      role: 'doctor',
      hospitalId,
      invitedBy: actor?.userId as string,
      fullName: offer.fullName,
    });
    await queueInviteEmail(db, invite.token, offer.email, 'doctor', hospitalId);
    return db.doctorInvite.findUniqueOrThrow({ where: { id: offer.id }, select: inviteSelect });
  },
});

// ── departments ──────────────────────────────────────────────────────────────

const Department = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  headDoctorId: z.string().nullable(),
  dailyCapacity: z.number().int(),
  defaultSlotMinutes: z.number().int(),
  workingHours: z.unknown().nullable(),
  doctorCount: z.number().int(),
  version: z.number().int(),
});
const deptSelect = {
  id: true,
  name: true,
  description: true,
  headDoctorId: true,
  dailyCapacity: true,
  defaultSlotMinutes: true,
  workingHours: true,
  version: true,
} as const;
const DeptBody = z.strictObject({
  name: z.string().trim().min(2).max(100),
  description: z.string().trim().max(500).nullable().optional(),
  headDoctorId: Id.nullable().optional(),
  dailyCapacity: z.number().int().min(1).max(1000).default(20),
  defaultSlotMinutes: z.number().int().min(5).max(240).default(30),
  workingHours: WorkingHours.optional(),
});
const onDept = (action: 'hospital.write') =>
  ({ action, resource: ['department', 'params.deptId'] }) as {
    action: 'hospital.write';
    resource: ['department', string];
  };

async function withCounts(
  db: Prisma.TransactionClient,
  hospitalId: string,
  depts: Array<Prisma.HospitalDepartmentGetPayload<{ select: typeof deptSelect }>>,
) {
  const counts = await db.doctor.groupBy({
    by: ['department'],
    // Doctors awaiting verification already belong to the department.
    where: {
      hospitalId,
      status: { in: ['approved', 'pending_hospital', 'suspended'] },
      department: { in: depts.map((d) => d.name) },
    },
    _count: { _all: true },
  });
  return depts.map((d) => ({ ...d, doctorCount: counts.find((c) => c.department === d.name)?._count._all ?? 0 }));
}

async function checkHead(db: Prisma.TransactionClient, hospitalId: string, headDoctorId: string | null | undefined) {
  if (headDoctorId && !(await db.doctor.count({ where: { id: headDoctorId, hospitalId } })))
    throw badRequest('The head of department must be a doctor of this hospital');
}

route(hospitalsRouter, {
  method: 'GET',
  path: '/me/departments',
  summary: 'Departments of my hospital with doctor counts',
  action: 'hospital.read',
  resource: 'tenant',
  paginated: true,
  response: z.array(Department),
  handler: async ({ db, actor, page: p }) => {
    const rows = await db.hospitalDepartment.findMany({
      where: { hospitalId: tenant(actor), isActive: true, deletedAt: null },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      select: deptSelect,
      ...cursorArgs(p),
    });
    // rows holds take + 1 entries (the extra one marks a next page); page() trims it.
    return page(await withCounts(db, tenant(actor), rows), p.take);
  },
});

route(hospitalsRouter, {
  method: 'POST',
  path: '/me/departments',
  summary: 'Add a department',
  action: 'hospital.write',
  resource: 'tenant',
  body: DeptBody,
  response: Department,
  handler: async ({ db, actor, body }) => {
    await checkHead(db, tenant(actor), body.headDoctorId);
    const d = await db.hospitalDepartment
      .create({
        data: { ...body, hospitalId: tenant(actor), workingHours: body.workingHours ?? {} },
        select: deptSelect,
      })
      .catch((err: unknown) => {
        if ((err as { code?: string }).code === 'P2002')
          throw conflict('ALREADY_EXISTS', 'A department with this name already exists');
        throw err;
      });
    return { ...d, doctorCount: 0 };
  },
});

route(hospitalsRouter, {
  method: 'PUT',
  path: '/me/departments/:deptId',
  summary: 'Edit a department (renaming moves its doctors with it)',
  ...onDept('hospital.write'),
  params: z.strictObject({ deptId: Id }),
  body: DeptBody.partial().extend({ version: z.number().int().min(1) }),
  response: Department,
  handler: async ({ db, actor, params, body }) => {
    const hospitalId = tenant(actor);
    const before = await db.hospitalDepartment.findFirst({
      where: { id: params.deptId, hospitalId, isActive: true },
      select: deptSelect,
    });
    if (!before) throw notFound('Department');
    await checkHead(db, hospitalId, body.headDoctorId);
    const { version, ...data } = body;
    const { count } = await db.hospitalDepartment.updateMany({
      where: { id: before.id, version },
      data: { ...data, version: { increment: 1 } },
    });
    if (!count) throw conflict('STALE_VERSION', 'The department changed elsewhere. Reload and try again.');
    if (body.name && body.name !== before.name)
      await db.doctor.updateMany({ where: { hospitalId, department: before.name }, data: { department: body.name } });
    const [after] = await withCounts(db, hospitalId, [
      await db.hospitalDepartment.findUniqueOrThrow({ where: { id: before.id }, select: deptSelect }),
    ]);
    return after as z.infer<typeof Department>;
  },
});

route(hospitalsRouter, {
  method: 'POST',
  path: '/me/departments/:deptId/deactivate',
  summary: 'Remove a department (only when no approved doctor is in it)',
  ...onDept('hospital.write'),
  params: z.strictObject({ deptId: Id }),
  status: 200,
  response: z.object({ ok: z.literal(true) }),
  handler: async ({ db, actor, params }) => {
    const hospitalId = tenant(actor);
    const dept = await db.hospitalDepartment.findFirst({
      where: { id: params.deptId, hospitalId, isActive: true },
      select: { id: true, name: true },
    });
    if (!dept) throw notFound('Department');
    const assigned = await db.doctor.count({
      where: { hospitalId, department: dept.name, status: { in: ['approved', 'pending_hospital', 'suspended'] } },
    });
    if (assigned) throw conflict('DEPARTMENT_IN_USE', `Move the ${assigned} doctor(s) in this department first`);
    await db.hospitalDepartment.update({
      where: { id: dept.id },
      data: { isActive: false, version: { increment: 1 } },
    });
    return { ok: true as const };
  },
});

// ── appointments at my hospital ──────────────────────────────────────────────

route(hospitalsRouter, {
  method: 'GET',
  path: '/me/appointments',
  summary: 'Appointments at my hospital (filter by local date / status / doctor)',
  action: 'appointment.read',
  resource: 'tenant',
  paginated: true,
  query: z.strictObject({
    date: DateOnly.optional(),
    status: z.enum(['scheduled', 'confirmed', 'completed', 'cancelled', 'no_show', 'walk_in']).optional(),
    doctorId: Id.optional(),
  }),
  response: z.array(Appointment),
  handler: async ({ db, actor, query, page: p }) => {
    let startsAt: { gte: Date; lt: Date } | undefined;
    if (query.date) {
      if (!isCalendarDate(query.date)) throw badRequest('date must be a real calendar date');
      const h = await db.hospital.findUniqueOrThrow({ where: { id: tenant(actor) }, select: { timeZone: true } });
      startsAt = localDayRange(query.date, h.timeZone || DEFAULT_TIME_ZONE);
    }
    const rows = await db.appointment.findMany({
      where: {
        hospitalId: tenant(actor),
        deletedAt: null,
        ...(startsAt && { startsAt }),
        ...(query.status && { status: query.status }),
        ...(query.doctorId && { doctorId: query.doctorId }),
      },
      orderBy: [{ startsAt: 'desc' }, { id: 'desc' }],
      select: appointmentSelect,
      ...cursorArgs(p),
    });
    return page(rows.map(appointmentView), p.take);
  },
});

route(hospitalsRouter, {
  method: 'POST',
  path: '/me/appointments/walk-in',
  summary: 'Book a walk-in for a registered patient (reception)',
  action: 'appointment.write',
  resource: 'tenant',
  idempotent: true,
  body: z.strictObject({
    patientId: Id.describe('MediVault patient id'),
    doctorId: Id,
    date: DateOnly,
    time: HHMM,
    reason: z.string().trim().min(3).max(2000).default('Walk-in'),
  }),
  response: Appointment,
  handler: async ({ db, actor, body }) => {
    const hospitalId = tenant(actor);
    const patient = await db.patient.findFirst({
      where: { OR: [{ id: body.patientId }, { uniquePatientId: body.patientId }], deletedAt: null },
      select: { id: true },
    });
    if (!patient) throw notFound('Patient (register the patient first)');
    const doctor = await db.doctor.findFirst({
      where: { id: body.doctorId, hospitalId, status: 'approved' },
      select: { id: true },
    });
    if (!doctor) throw badRequest('The doctor must be an approved doctor of this hospital');
    const h = await db.hospital.findUniqueOrThrow({ where: { id: hospitalId }, select: { timeZone: true } });
    const tz = h.timeZone || DEFAULT_TIME_ZONE;
    if (!isCalendarDate(body.date)) throw badRequest('date must be a real calendar date');
    const startsAt = zonedToInstant(body.date, hhmmToMinutes(body.time) as number, tz);
    const day = await db.doctorAvailability.findFirst({
      where: { doctorId: doctor.id, dayOfWeek: new Date(`${body.date}T00:00:00Z`).getUTCDay(), isActive: true },
    });
    const endsAt = new Date(startsAt.getTime() + (day?.slotDurationMinutes ?? 15) * 60_000);
    const range = localDayRange(body.date, tz);
    const tokenNumber =
      1 + (await db.appointment.count({ where: { doctorId: doctor.id, startsAt: { gte: range.gte, lt: range.lt } } }));
    const created = await db.appointment
      .create({
        data: {
          patientId: patient.id,
          doctorId: doctor.id,
          hospitalId,
          startsAt,
          endsAt,
          reason: body.reason,
          status: 'walk_in',
          tokenNumber,
        },
        select: appointmentSelect,
      })
      .catch((err: unknown) => {
        if ((err as { code?: string }).code === 'P2002')
          throw conflict('SLOT_TAKEN', 'The doctor already has an appointment at that time');
        throw err;
      });
    return appointmentView(created);
  },
});

// ── reception: register a walk-in patient (duplicate check first, 5.13) ──────

route(hospitalsRouter, {
  method: 'POST',
  path: '/me/patients',
  summary: 'Register a walk-in patient; possible duplicates are returned (409) unless confirmed new',
  action: 'patient.write',
  resource: 'tenant',
  idempotent: true,
  body: z.strictObject({
    fullName: z.string().trim().min(2).max(200),
    phone: Phone,
    dob: DateOnly.optional(),
    gender: z.enum(['Male', 'Female', 'Other', 'Prefer not to say']).optional(),
    confirmedNotDuplicate: z.boolean().default(false),
  }),
  response: z.object({ id: z.string(), uniquePatientId: z.string(), fullName: z.string() }),
  handler: async ({ db, body }) => {
    if (!body.confirmedNotDuplicate) {
      const candidates = await db.$queryRaw<
        Array<{ uniquePatientId: string; fullName: string; exact: boolean; sim: number }>
      >`
        SELECT "uniquePatientId", "fullName",
               (phone = ${body.phone} AND dob = ${body.dob ?? null}::date) AS exact,
               similarity("fullName", ${body.fullName}) AS sim
        FROM patients
        WHERE "deletedAt" IS NULL
          AND ((phone = ${body.phone} AND dob = ${body.dob ?? null}::date) OR similarity("fullName", ${body.fullName}) >= 0.6)
        ORDER BY exact DESC, sim DESC LIMIT 10`;
      if (candidates.length)
        throw new AppError(
          409,
          'POSSIBLE_DUPLICATE',
          'Possible existing records — check them with the patient before creating a new one',
          {
            candidates: candidates.map((c) => ({
              uniquePatientId: c.uniquePatientId,
              fullName: c.fullName,
              matchedOn: c.exact ? 'phone_and_dob' : 'name',
              nameSimilarity: Math.round(Number(c.sim) * 100) / 100,
            })),
          },
        );
    }
    return db.patient.create({
      data: {
        fullName: body.fullName,
        phone: body.phone,
        dob: body.dob ? toDateOnly(body.dob) : null,
        gender: body.gender ?? null,
      },
      select: { id: true, uniquePatientId: true, fullName: true },
    });
  },
});

// ── revenue, compliance, staff notices ───────────────────────────────────────

route(hospitalsRouter, {
  method: 'GET',
  path: '/me/revenue',
  summary: 'Paid-invoice totals (paise) of my hospital by day and by doctor',
  action: 'billing.read',
  resource: 'tenant',
  query: z.strictObject({ from: DateOnly.optional(), to: DateOnly.optional() }),
  response: z.object({
    from: z.string(),
    to: z.string(),
    totalPaise: z.number().int(),
    invoices: z.number().int(),
    byDay: z.array(z.object({ day: z.string(), paidPaise: z.number().int(), invoices: z.number().int() })),
    byDoctor: z.array(
      z.object({
        doctorId: z.string().nullable(),
        doctorName: z.string().nullable(),
        paidPaise: z.number().int(),
        invoices: z.number().int(),
      }),
    ),
  }),
  handler: async ({ db, actor, query }) => {
    const today = new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);
    const from = query.from ?? `${today.slice(0, 8)}01`;
    const to = query.to ?? today;
    if (from > to) throw badRequest('from must not be after to');
    const rows = await db.$queryRaw<Array<{ day: Date; doctor_id: string | null; paid: bigint; n: bigint }>>`
      SELECT ("paidAt" AT TIME ZONE 'Asia/Kolkata')::date AS day, "doctorId" AS doctor_id, sum("totalPaise")::bigint AS paid, count(*)::bigint AS n
      FROM invoices
      WHERE "hospitalId" = ${tenant(actor)} AND status = 'paid' AND "deletedAt" IS NULL
        AND ("paidAt" AT TIME ZONE 'Asia/Kolkata')::date BETWEEN ${from}::date AND ${to}::date
      GROUP BY 1, 2`;
    const doctors = await db.doctor.findMany({
      where: { id: { in: rows.map((r) => r.doctor_id).filter((x): x is string => !!x) } },
      select: { id: true, fullName: true },
    });
    const byDay = new Map<string, { paidPaise: number; invoices: number }>();
    const byDoctor = new Map<string | null, { paidPaise: number; invoices: number }>();
    for (const r of rows) {
      for (const [m, k] of [
        [byDay, r.day.toISOString().slice(0, 10)],
        [byDoctor, r.doctor_id],
      ] as const) {
        const g = (m as Map<string | null, { paidPaise: number; invoices: number }>).get(k) ?? {
          paidPaise: 0,
          invoices: 0,
        };
        g.paidPaise += Number(r.paid);
        g.invoices += Number(r.n);
        (m as Map<string | null, { paidPaise: number; invoices: number }>).set(k, g);
      }
    }
    return {
      from,
      to,
      totalPaise: rows.reduce((s, r) => s + Number(r.paid), 0),
      invoices: rows.reduce((s, r) => s + Number(r.n), 0),
      byDay: [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([day, g]) => ({ day, ...g })),
      byDoctor: [...byDoctor.entries()]
        .sort((a, b) => b[1].paidPaise - a[1].paidPaise)
        .map(([doctorId, g]) => ({
          doctorId,
          doctorName: doctors.find((d) => d.id === doctorId)?.fullName ?? null,
          ...g,
        })),
    };
  },
});

route(hospitalsRouter, {
  method: 'GET',
  path: '/me/compliance',
  summary: 'Operational indicators from my hospital’s own records (not a certification)',
  action: 'audit.report',
  resource: 'tenant',
  response: z.object({
    hospitalId: z.string(),
    doctors: z.number().int(),
    controls: z.array(
      z.object({ id: z.string(), label: z.string(), status: z.enum(['active', 'attention']), detail: z.string() }),
    ),
    generatedAt: Iso,
    note: z.string(),
  }),
  handler: async ({ db, actor }) => {
    const hospitalId = tenant(actor);
    const since = new Date(Date.now() - 30 * 86_400_000);
    const overdueBefore = new Date(Date.now() - 72 * 3_600_000);
    const members = await db.hospitalMembership.findMany({
      where: { hospitalId, status: 'ACTIVE' },
      select: { userId: true },
    });
    const memberIds = members.map((m) => m.userId);
    const [doctors, allowed, denied, breakGlass, pendingReview, overdueReview, adminChanges, withMfa, consent] =
      await Promise.all([
        db.doctor.count({ where: { hospitalId } }),
        db.accessAudit.count({
          where: { actingHospitalId: hospitalId, decision: 'ALLOW', occurredAt: { gte: since } },
        }),
        db.accessAudit.count({ where: { actingHospitalId: hospitalId, decision: 'DENY', occurredAt: { gte: since } } }),
        db.breakGlassSession.count({ where: { hospitalId, startedAt: { gte: since } } }),
        db.breakGlassSession.count({ where: { hospitalId, reviewedAt: null } }),
        db.breakGlassSession.count({ where: { hospitalId, reviewedAt: null, startedAt: { lt: overdueBefore } } }),
        db.adminAudit.count({ where: { actingHospitalId: hospitalId, occurredAt: { gte: since } } }),
        memberIds.length
          ? db.mfaFactor
              .findMany({
                where: { userId: { in: memberIds }, confirmedAt: { not: null }, disabledAt: null },
                select: { userId: true },
                distinct: ['userId'],
              })
              .then((r) => r.length)
          : Promise.resolve(0),
        db.$queryRaw<
          Array<{ active: bigint; revoked: bigint }>
        >`SELECT active, revoked FROM mv_hospital_consent_counts(${hospitalId})`.then(
          (r) => r[0] ?? { active: 0n, revoked: 0n },
        ),
      ]);
    const s = (ok: boolean) => (ok ? ('active' as const) : ('attention' as const));
    return {
      hospitalId,
      doctors,
      controls: [
        {
          id: 'access_audit',
          label: 'Access to patient records is logged',
          status: s(allowed + denied > 0),
          detail: `${allowed} allowed and ${denied} refused accesses in the last 30 days`,
        },
        {
          id: 'consent',
          label: 'Record access requires the patient’s consent',
          status: 'active' as const,
          detail: `${Number(consent.active)} active and ${Number(consent.revoked)} revoked grants held by this hospital’s clinicians`,
        },
        {
          id: 'break_glass',
          label: 'Emergency (break-glass) access reviewed within 72 hours',
          status: s(overdueReview === 0),
          detail: `${breakGlass} in the last 30 days; ${pendingReview} awaiting review, ${overdueReview} overdue`,
        },
        {
          id: 'mfa',
          label: 'Staff use two-step verification',
          status: s(withMfa === memberIds.length),
          detail: `${withMfa} of ${memberIds.length} staff accounts have an authenticator app`,
        },
        {
          id: 'admin_audit',
          label: 'Administrative changes are logged',
          status: 'active' as const,
          detail: `${adminChanges} administrative changes recorded in the last 30 days`,
        },
      ],
      generatedAt: new Date(),
      note: 'Operational indicators from this hospital’s own records. This is not a certification or a statement of legal compliance.',
    };
  },
});

route(hospitalsRouter, {
  method: 'POST',
  path: '/me/notices',
  summary: 'Send an in-app notice to my hospital’s doctors and/or staff',
  action: 'staff.manage',
  resource: 'tenant',
  idempotent: true,
  rateLimit: 'export',
  body: z.strictObject({
    audience: z.enum(['all', 'doctors', 'staff']),
    title: z.string().trim().min(3).max(200),
    message: z.string().trim().min(3).max(2000),
  }),
  response: z.object({ recipients: z.number().int() }),
  handler: async ({ db, actor, body }) => {
    const hospitalId = tenant(actor);
    const members = await db.hospitalMembership.findMany({
      where: {
        hospitalId,
        status: 'ACTIVE',
        userId: { not: actor?.userId as string },
        ...(body.audience === 'doctors' && { role: 'doctor' }),
        ...(body.audience === 'staff' && { role: { not: 'doctor' } }),
      },
      select: { userId: true },
      take: 2000,
    });
    if (!members.length) throw conflict('NO_RECIPIENTS', 'There is nobody in that audience yet');
    for (const m of members)
      await notifyUser(
        db,
        { userId: m.userId, type: 'hospital_notice', title: body.title, message: body.message },
        hospitalId,
      );
    return { recipients: members.length };
  },
});
