// /api/v1/platform — platform administration (platform_admin / super_admin).
// Platform administrators administer tenants, never clinical data (§3.4): hospital
// and doctor records, patient *accounts* (identity and status only) and the
// administrator team. Every change is in the hash-chained admin audit; decisions
// are compare-and-set state transitions with reasons where a person is affected.
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { platformRouter } from './routes.ts';
import { cursorArgs, Id, Iso, IsoOpt, page, route } from '../../platform/http/route.ts';
import { badRequest, conflict, notFound } from '../../platform/http/errors.ts';
import { adminActorOf, recordAdmin } from '../../platform/audit/admin.ts';
import { createInvite, normaliseEmail } from '../../platform/auth/invites.ts';
import { PLATFORM_ROLES } from '../../platform/auth/policy.ts';
import { revokeAllForUser } from '../../platform/auth/sessions.ts';
import { notifyUser, queueInviteEmail } from '../../platform/outbox/outbox.ts';
import { workspaceOf } from '../doctors/onboarding.ts';

const read = { action: 'platform.read', resource: 'none' } as const;
const admins = { action: 'platform.admins', resource: 'none' } as const;
const PlatformRole = z.enum(PLATFORM_ROLES as unknown as ['platform_admin', 'super_admin']);

async function notifyHospitalAdmins(db: Prisma.TransactionClient, hospitalId: string, title: string, message: string) {
  const members = await db.hospitalMembership.findMany({
    where: { hospitalId, role: 'hospital_admin', status: 'ACTIVE' },
    select: { userId: true },
  });
  for (const m of members)
    await notifyUser(
      db,
      { userId: m.userId, type: 'verification', title, message, email: { subject: title } },
      hospitalId,
    );
}

// ── counts ───────────────────────────────────────────────────────────────────

const Counts = z.object({
  totalDoctors: z.number().int(),
  approvedDoctors: z.number().int(),
  pendingDoctors: z.number().int(),
  totalPatients: z.number().int(),
  totalHospitals: z.number().int(),
  pendingHospitals: z.number().int(),
  totalAppointments: z.number().int(),
});

async function counts(db: Prisma.TransactionClient) {
  const [totalDoctors, approvedDoctors, pendingDoctors, totalPatients, totalHospitals, pendingHospitals, appts] =
    await Promise.all([
      db.doctor.count(),
      db.doctor.count({ where: { status: 'approved' } }),
      db.doctor.count({ where: { status: { in: ['pending_admin', 'pending_hospital'] } } }),
      db.patient.count({ where: { deletedAt: null } }),
      db.hospital.count({ where: { deletedAt: null } }),
      db.hospital.count({ where: { status: 'pending' } }),
      db.$queryRaw<Array<{ appointments: bigint }>>`SELECT appointments FROM mv_platform_counts()`,
    ]);
  return {
    totalDoctors,
    approvedDoctors,
    pendingDoctors,
    totalPatients,
    totalHospitals,
    pendingHospitals,
    totalAppointments: Number(appts[0]?.appointments ?? 0),
  };
}

route(platformRouter, {
  method: 'GET',
  path: '/stats',
  summary: 'Platform counts (aggregates only)',
  ...read,
  response: Counts,
  handler: ({ db }) => counts(db),
});

route(platformRouter, {
  method: 'GET',
  path: '/public-stats',
  summary: 'Headline counts for the landing page (approved hospitals and doctors, registered patients)',
  public: 'landing page headline counts (aggregates, no personal data)',
  rateLimit: 'search',
  response: z.object({
    hospitals: z.number().int(),
    doctors: z.number().int(),
    patients: z.number().int(),
    appointments: z.number().int(),
  }),
  handler: async ({ db }) => {
    const [hospitals, doctors, patients, appts] = await Promise.all([
      db.hospital.count({ where: { status: 'approved', deletedAt: null } }),
      db.doctor.count({ where: { status: 'approved' } }),
      db.patient.count({ where: { deletedAt: null } }),
      db.$queryRaw<Array<{ appointments: bigint }>>`SELECT appointments FROM mv_platform_counts()`,
    ]);
    return { hospitals, doctors, patients, appointments: Number(appts[0]?.appointments ?? 0) };
  },
});

// ── my administrator profile ─────────────────────────────────────────────────

const Me = z.object({
  userId: z.string(),
  email: z.string().nullable(),
  mobile: z.string().nullable(),
  firstName: z.string().nullable(),
  lastName: z.string().nullable(),
  role: z.string(),
  lastLoginAt: IsoOpt,
});
const meSelect = {
  userId: true,
  email: true,
  mobile: true,
  firstName: true,
  lastName: true,
  role: true,
  lastLoginAt: true,
} as const;

route(platformRouter, {
  method: 'GET',
  path: '/me',
  summary: 'My administrator profile',
  ...read,
  response: Me,
  handler: ({ db, actor }) =>
    db.user.findUniqueOrThrow({ where: { userId: actor?.userId as string }, select: meSelect }),
});

route(platformRouter, {
  method: 'PUT',
  path: '/me',
  summary: 'Change my name (e-mail and phone change through the verified contact flow)',
  action: 'account.self',
  resource: 'none',
  body: z.strictObject({
    firstName: z.string().trim().min(1).max(100).optional(),
    lastName: z.string().trim().max(100).optional(),
  }),
  response: Me,
  handler: async ({ db, actor, req, body }) => {
    const after = await db.user.update({ where: { userId: actor?.userId as string }, data: body, select: meSelect });
    await recordAdmin(db, adminActorOf(req), {
      action: 'admin.profile',
      targetType: 'user',
      targetId: after.userId,
      after: body,
    });
    return after;
  },
});

// ── the administrator team ───────────────────────────────────────────────────

const TeamMember = z.object({
  userId: z.string(),
  email: z.string().nullable(),
  firstName: z.string().nullable(),
  lastName: z.string().nullable(),
  role: z.string(),
  isActive: z.boolean(),
  createdAt: Iso,
  lastLoginAt: IsoOpt,
});
const teamSelect = {
  userId: true,
  email: true,
  firstName: true,
  lastName: true,
  role: true,
  isActive: true,
  createdAt: true,
  lastLoginAt: true,
} as const;

route(platformRouter, {
  method: 'GET',
  path: '/team',
  summary: 'Platform administrators',
  ...read,
  response: z.array(TeamMember),
  handler: ({ db }) =>
    db.user.findMany({
      where: { role: { in: [...PLATFORM_ROLES] } },
      select: teamSelect,
      orderBy: { createdAt: 'asc' },
      take: 500,
    }),
});

route(platformRouter, {
  method: 'POST',
  path: '/team',
  summary: 'Invite a platform administrator (they set their own password and authenticator)',
  ...admins,
  idempotent: true,
  body: z.strictObject({
    email: z.email().max(254),
    role: PlatformRole,
    fullName: z.string().trim().max(200).optional(),
  }),
  response: z.object({ inviteId: z.string(), role: z.string(), expiresAt: Iso }),
  handler: async ({ db, actor, req, body }) => {
    const email = normaliseEmail(body.email);
    if (await db.user.count({ where: { email } }))
      throw conflict('EMAIL_IN_USE', 'An account with this e-mail already exists');
    const invite = await createInvite(db, {
      email,
      role: body.role,
      hospitalId: null,
      invitedBy: actor?.userId as string,
      fullName: body.fullName ?? null,
    });
    await queueInviteEmail(db, invite.token, email, body.role, null);
    await recordAdmin(db, adminActorOf(req), {
      action: 'admin.invite',
      targetType: 'invite',
      targetId: invite.id,
      after: { role: body.role },
    });
    return { inviteId: invite.id, role: body.role, expiresAt: invite.expiresAt };
  },
});

route(platformRouter, {
  method: 'PUT',
  path: '/team/:userId',
  summary: 'Change another administrator’s role or active state (signs them out)',
  ...admins,
  params: z.strictObject({ userId: Id }),
  body: z
    .strictObject({ role: PlatformRole.optional(), isActive: z.boolean().optional() })
    .refine((b) => b.role !== undefined || b.isActive !== undefined, 'Nothing to change'),
  response: TeamMember,
  handler: async ({ db, actor, req, params, body }) => {
    if (params.userId === actor?.userId) throw badRequest('You cannot change your own administrator account');
    const before = await db.user.findFirst({
      where: { userId: params.userId, role: { in: [...PLATFORM_ROLES] } },
      select: teamSelect,
    });
    if (!before) throw notFound('Administrator');
    const after = await db.user.update({ where: { userId: params.userId }, data: body, select: teamSelect });
    await revokeAllForUser(db, params.userId, 'admin_account_changed');
    await recordAdmin(db, adminActorOf(req), {
      action: 'admin.update',
      targetType: 'user',
      targetId: params.userId,
      before,
      after,
    });
    return after;
  },
});

// ── hospitals ────────────────────────────────────────────────────────────────

const AdminHospital = z.object({
  id: z.string(),
  name: z.string(),
  hospitalType: z.string().nullable(),
  city: z.string(),
  state: z.string(),
  email: z.string(),
  phone: z.string(),
  registrationNumber: z.string().nullable(),
  licenseNumber: z.string().nullable(),
  kind: z.enum(['HOSPITAL', 'INDEPENDENT_PRACTICE']),
  status: z.string(),
  rejectionReason: z.string().nullable(),
  suspensionReason: z.string().nullable(),
  adminName: z.string().nullable(),
  adminEmail: z.string().nullable(),
  submittedAt: IsoOpt,
  verifiedAt: IsoOpt,
  createdAt: Iso,
  version: z.number().int(),
});
const hospitalSelect = Object.fromEntries(Object.keys(AdminHospital.shape).map((k) => [k, true])) as Record<
  keyof typeof AdminHospital.shape,
  true
>;
const HOSPITAL_DECISIONS = {
  approve: { from: ['pending'], to: 'approved', reason: false },
  reject: { from: ['pending'], to: 'rejected', reason: true },
  suspend: { from: ['approved'], to: 'suspended', reason: true },
  reinstate: { from: ['suspended'], to: 'approved', reason: false },
} as const;

route(platformRouter, {
  method: 'GET',
  path: '/hospitals',
  summary: 'All hospitals and applications',
  ...read,
  paginated: true,
  query: z.strictObject({
    status: z.enum(['pending', 'approved', 'rejected', 'suspended', 'inactive']).optional(),
    kind: z.enum(['HOSPITAL', 'INDEPENDENT_PRACTICE']).optional(),
    search: z.string().trim().max(100).optional(),
  }),
  response: z.array(AdminHospital),
  handler: async ({ db, query, page: p }) => {
    const rows = await db.hospital.findMany({
      where: {
        deletedAt: null,
        ...(query.status && { status: query.status }),
        ...(query.kind && { kind: query.kind }),
        ...(query.search && {
          OR: [
            { name: { contains: query.search, mode: 'insensitive' } },
            { registrationNumber: { contains: query.search, mode: 'insensitive' } },
          ],
        }),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: hospitalSelect,
      ...cursorArgs(p),
    });
    return page(rows, p.take);
  },
});

/**
 * An independent practice and its owning doctor are verified together (decision 2026-10-06):
 * approving the practice verifies the doctor's registration and activates the profile;
 * rejecting it rejects the doctor's application. Suspension acts on the practice only (no
 * clinical action is possible at a suspended tenant). The doctor is told either way, and a
 * fresh invitation is sent on approval if the first one lapsed unaccepted.
 */
async function decidePracticeOwner(
  db: Prisma.TransactionClient,
  adminUserId: string,
  h: { id: string; name: string; ownerDoctorId: string | null },
  body: { decision: keyof typeof HOSPITAL_DECISIONS; reason?: string | undefined },
) {
  const doctorId = h.ownerDoctorId as string;
  const verified = {
    verifiedBy: 'admin',
    verifiedById: adminUserId,
    verifiedAt: new Date(),
    version: { increment: 1 },
  };
  if (body.decision === 'approve')
    await db.doctor.updateMany({
      where: { id: doctorId, status: 'pending_admin' },
      data: { ...verified, status: 'approved', isActive: true, rejectionReason: null },
    });
  if (body.decision === 'reject')
    await db.doctor.updateMany({
      where: { id: doctorId, status: 'pending_admin' },
      data: { ...verified, status: 'rejected', rejectionReason: body.reason ?? null },
    });
  const d = await db.doctor.findUniqueOrThrow({
    where: { id: doctorId },
    select: { userId: true, email: true, fullName: true },
  });
  const to = HOSPITAL_DECISIONS[body.decision].to;
  if (d.userId) {
    await notifyUser(db, {
      userId: d.userId,
      type: 'verification',
      title: `Practice ${to}`,
      message: body.reason ? `Reason: ${body.reason}` : `${h.name} is now ${to}.`,
      email: { subject: `Your practice is ${to}` },
    });
  } else if (body.decision === 'approve') {
    const live = await db.userInvite.count({
      where: { email: d.email, hospitalId: h.id, acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
    });
    if (!live) {
      const invite = await createInvite(db, {
        email: d.email,
        role: 'doctor',
        hospitalId: h.id,
        invitedBy: adminUserId,
        fullName: d.fullName,
      });
      await queueInviteEmail(db, invite.token, d.email, 'doctor', h.id);
    }
  }
}

route(platformRouter, {
  method: 'POST',
  path: '/hospitals/:id/decision',
  summary:
    'Approve, reject, suspend or reinstate a hospital or independent practice (reasons required to reject or suspend)',
  action: 'platform.tenants',
  resource: ['hospital', 'params.id'],
  params: z.strictObject({ id: Id }),
  body: z.strictObject({
    decision: z.enum(['approve', 'reject', 'suspend', 'reinstate']),
    reason: z.string().trim().min(5).max(1000).optional(),
  }),
  status: 200,
  response: AdminHospital,
  handler: async ({ db, actor, req, params, body }) => {
    const rule = HOSPITAL_DECISIONS[body.decision];
    if (rule.reason && !body.reason) throw badRequest('Give the reason');
    // An independent practice's approval verifies its doctor: the §7.0.1 consistency check applies.
    if (body.decision === 'approve') {
      const owner = await db.hospital.findUnique({
        where: { id: params.id },
        select: { ownerDoctor: { select: { specialization: true, professionType: true } } },
      });
      if (owner?.ownerDoctor) {
        const ws = await workspaceOf(db, owner.ownerDoctor);
        if (ws.problem) throw conflict('PROFESSION_WORKSPACE_MISMATCH', ws.problem, { workspace: ws.workspace });
      }
    }
    const data: Prisma.HospitalUpdateManyMutationInput = {
      status: rule.to,
      verifiedByAdminId: actor?.userId as string,
      verifiedAt: new Date(),
      version: { increment: 1 },
    };
    if (body.decision === 'reject') data.rejectionReason = body.reason;
    if (body.decision === 'suspend') data.suspensionReason = body.reason;
    if (body.decision === 'reinstate') data.suspensionReason = null;
    const { count } = await db.hospital.updateMany({ where: { id: params.id, status: { in: [...rule.from] } }, data });
    if (!count)
      throw conflict('STATUS_CHANGED', `A hospital can be ${body.decision}d only from ${rule.from.join(' / ')}`);
    const h = await db.hospital.findUniqueOrThrow({
      where: { id: params.id },
      select: { ...hospitalSelect, adminUserId: true, ownerDoctorId: true },
    });
    if (h.ownerDoctorId) await decidePracticeOwner(db, actor?.userId as string, h, body);
    // Approval makes the applicant's administrator role effective; if their invitation
    // lapsed unaccepted, a fresh one is sent.
    else if (body.decision === 'approve' && !h.adminUserId && h.adminEmail) {
      const live = await db.userInvite.count({
        where: { email: h.adminEmail, hospitalId: h.id, acceptedAt: null, expiresAt: { gt: new Date() } },
      });
      if (!live) {
        const invite = await createInvite(db, {
          email: h.adminEmail,
          role: 'hospital_admin',
          hospitalId: h.id,
          invitedBy: actor?.userId as string,
          fullName: h.adminName,
        });
        await queueInviteEmail(db, invite.token, h.adminEmail, 'hospital_admin', h.id);
      }
    }
    if (!h.ownerDoctorId)
      await notifyHospitalAdmins(
        db,
        h.id,
        `Hospital ${rule.to}`,
        body.reason ? `Reason: ${body.reason}` : `${h.name} is now ${rule.to}.`,
      );
    await recordAdmin(db, adminActorOf(req), {
      action: `hospital.${body.decision}`,
      targetType: 'hospital',
      targetId: h.id,
      after: { status: rule.to, kind: h.kind },
      reason: body.reason ?? null,
    });
    return Object.fromEntries(
      Object.entries(h).filter(([k]) => k !== 'adminUserId' && k !== 'ownerDoctorId'),
    ) as z.infer<typeof AdminHospital>;
  },
});

// ── doctors ──────────────────────────────────────────────────────────────────

const AdminDoctor = z.object({
  id: z.string(),
  fullName: z.string(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  degree: z.string().nullable(),
  specialization: z.string().nullable(),
  professionType: z.string().nullable(),
  medicalCouncil: z.string().nullable(),
  medicalCouncilRegNo: z.string().nullable(),
  doctorType: z.string().nullable(),
  hospitalId: z.string().nullable(),
  status: z.string(),
  rejectionReason: z.string().nullable(),
  suspensionReason: z.string().nullable(),
  createdAt: Iso,
  version: z.number().int(),
});
const doctorSelect = Object.fromEntries(Object.keys(AdminDoctor.shape).map((k) => [k, true])) as Record<
  keyof typeof AdminDoctor.shape,
  true
>;
const DOCTOR_DECISIONS = {
  approve: { from: ['pending_admin'], to: 'approved', reason: false },
  reject: { from: ['pending_admin'], to: 'rejected', reason: true },
  suspend: { from: ['approved', 'pending_admin', 'pending_hospital'], to: 'suspended', reason: true },
  reinstate: { from: ['suspended'], to: 'approved', reason: false },
} as const;

route(platformRouter, {
  method: 'GET',
  path: '/doctors',
  summary: 'All doctors (registration details for verification)',
  ...read,
  paginated: true,
  query: z.strictObject({
    status: z.enum(['pending_hospital', 'pending_admin', 'approved', 'rejected', 'inactive', 'suspended']).optional(),
    type: z.enum(['hospital', 'individual']).optional(),
    search: z.string().trim().max(100).optional(),
  }),
  response: z.array(AdminDoctor),
  handler: async ({ db, query, page: p }) => {
    const rows = await db.doctor.findMany({
      where: {
        ...(query.status && { status: query.status }),
        ...(query.type && { doctorType: query.type }),
        ...(query.search && {
          OR: [
            { fullName: { contains: query.search, mode: 'insensitive' } },
            { medicalCouncilRegNo: { contains: query.search, mode: 'insensitive' } },
          ],
        }),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: doctorSelect,
      ...cursorArgs(p),
    });
    return page(rows, p.take);
  },
});

route(platformRouter, {
  method: 'POST',
  path: '/doctors/:id/decision',
  summary: 'Approve or reject an independent practitioner; suspend or reinstate any doctor (reasons required)',
  action: 'platform.tenants',
  resource: ['doctor', 'params.id'],
  params: z.strictObject({ id: Id }),
  body: z.strictObject({
    decision: z.enum(['approve', 'reject', 'suspend', 'reinstate']),
    reason: z.string().trim().min(5).max(1000).optional(),
  }),
  status: 200,
  response: AdminDoctor,
  handler: async ({ db, actor, req, params, body }) => {
    const rule = DOCTOR_DECISIONS[body.decision];
    if (rule.reason && !body.reason) throw badRequest('Give the reason');
    if (body.decision === 'approve') {
      const pending = await db.doctor.findUnique({
        where: { id: params.id },
        select: { specialization: true, professionType: true },
      });
      const ws = pending ? await workspaceOf(db, pending) : null;
      if (ws?.problem) throw conflict('PROFESSION_WORKSPACE_MISMATCH', ws.problem, { workspace: ws.workspace });
    }
    if (
      (body.decision === 'approve' || body.decision === 'reject') &&
      (await db.hospital.count({ where: { ownerDoctorId: params.id } }))
    )
      throw conflict(
        'DECIDE_PRACTICE',
        'This doctor applied with an independent practice: decide the practice application',
      );
    const data: Prisma.DoctorUpdateManyMutationInput = {
      status: rule.to,
      verifiedBy: 'admin',
      verifiedById: actor?.userId as string,
      verifiedAt: new Date(),
      version: { increment: 1 },
    };
    if (body.decision === 'reject') data.rejectionReason = body.reason;
    if (body.decision === 'suspend')
      Object.assign(data, { suspensionReason: body.reason, forceSuspendedByAdmin: true, isActive: false });
    if (body.decision === 'reinstate')
      Object.assign(data, { suspensionReason: null, forceSuspendedByAdmin: false, isActive: true });
    if (body.decision === 'approve') data.isActive = true;
    const { count } = await db.doctor.updateMany({ where: { id: params.id, status: { in: [...rule.from] } }, data });
    if (!count)
      throw conflict('STATUS_CHANGED', `A doctor can be ${body.decision}d only from ${rule.from.join(' / ')}`);
    const d = await db.doctor.findUniqueOrThrow({
      where: { id: params.id },
      select: { ...doctorSelect, userId: true },
    });
    if (d.userId) {
      if (body.decision === 'suspend') await revokeAllForUser(db, d.userId, 'doctor_suspended');
      await notifyUser(db, {
        userId: d.userId,
        type: 'verification',
        title: `Registration ${rule.to}`,
        message: body.reason ? `Reason: ${body.reason}` : `Your profile is now ${rule.to}.`,
        email: { subject: `Registration ${rule.to}` },
      });
    }
    if (body.decision === 'suspend' && d.hospitalId)
      await notifyHospitalAdmins(
        db,
        d.hospitalId,
        'Doctor suspended by the platform',
        `Dr. ${d.fullName} was suspended. Reason: ${body.reason}`,
      );
    await recordAdmin(db, adminActorOf(req), {
      action: `doctor.${body.decision}`,
      targetType: 'doctor',
      targetId: d.id,
      after: { status: rule.to },
      reason: body.reason ?? null,
    });
    return Object.fromEntries(Object.entries(d).filter(([k]) => k !== 'userId')) as z.infer<typeof AdminDoctor>;
  },
});

// ── patient accounts (identity and status only, never records) ───────────────

const AdminPatient = z.object({
  id: z.string(),
  uniquePatientId: z.string(),
  fullName: z.string(),
  gender: z.string().nullable(),
  city: z.string().nullable(),
  state: z.string().nullable(),
  isActive: z.boolean(),
  createdAt: Iso,
});
const patientSelect = {
  id: true,
  uniquePatientId: true,
  fullName: true,
  gender: true,
  city: true,
  state: true,
  isActive: true,
  createdAt: true,
} as const;

route(platformRouter, {
  method: 'GET',
  path: '/patients',
  summary: 'Patient accounts (search by name or MediVault id)',
  ...read,
  paginated: true,
  rateLimit: 'search',
  query: z.strictObject({ search: z.string().trim().max(100).optional() }),
  response: z.array(AdminPatient),
  handler: async ({ db, query, page: p }) => {
    const rows = await db.patient.findMany({
      where: {
        deletedAt: null,
        ...(query.search && {
          OR: [
            { fullName: { contains: query.search, mode: 'insensitive' } },
            { uniquePatientId: { contains: query.search, mode: 'insensitive' } },
          ],
        }),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: patientSelect,
      ...cursorArgs(p),
    });
    return page(rows, p.take);
  },
});

route(platformRouter, {
  method: 'POST',
  path: '/patients/:id/status',
  summary: 'Deactivate or reactivate a patient account (fresh step-up; reason and typed confirmation required)',
  action: 'platform.tenants',
  resource: 'none',
  stepUp: true,
  params: z.strictObject({ id: Id }),
  body: z.strictObject({
    active: z.boolean(),
    reason: z.string().trim().min(10).max(1000),
    /** The patient's MediVault id, typed again by the administrator. */
    confirmUniquePatientId: z.string().trim(),
  }),
  status: 200,
  response: AdminPatient,
  handler: async ({ db, req, params, body }) => {
    const p = await db.patient.findUnique({ where: { id: params.id }, select: { ...patientSelect, userId: true } });
    if (!p) throw notFound('Patient');
    if (body.confirmUniquePatientId !== p.uniquePatientId)
      throw badRequest('The confirmation does not match the patient’s MediVault id');
    if (p.isActive === body.active) throw conflict('NO_CHANGE', body.active ? 'Already active' : 'Already deactivated');
    await db.patient.update({ where: { id: p.id }, data: { isActive: body.active, version: { increment: 1 } } });
    if (p.userId) {
      await db.user.update({ where: { userId: p.userId }, data: { isActive: body.active } });
      if (!body.active) {
        await revokeAllForUser(db, p.userId, 'account_deactivated');
        await notifyUser(db, {
          userId: p.userId,
          type: 'account',
          title: 'Account deactivated',
          message: 'Your MediVault account has been deactivated. Contact support to restore it.',
          sms: true,
        });
      }
    }
    await recordAdmin(db, adminActorOf(req), {
      action: body.active ? 'patient.reactivate' : 'patient.deactivate',
      targetType: 'patient',
      targetId: p.id,
      before: { isActive: p.isActive },
      after: { isActive: body.active },
      reason: body.reason,
    });
    return {
      id: p.id,
      uniquePatientId: p.uniquePatientId,
      fullName: p.fullName,
      gender: p.gender,
      city: p.city,
      state: p.state,
      createdAt: p.createdAt,
      isActive: body.active,
    };
  },
});

// ── admin audit ──────────────────────────────────────────────────────────────

route(platformRouter, {
  method: 'GET',
  path: '/audit',
  summary: 'Platform administrative changes (hash-chained admin audit, newest first)',
  ...read,
  paginated: true,
  query: z.strictObject({
    actorUserId: Id.optional(),
    action: z.string().trim().max(100).optional(),
    targetType: z.string().trim().max(60).optional(),
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
  }),
  response: z.array(
    z.object({
      id: z.string(),
      occurredAt: Iso,
      actorUserId: z.string(),
      actorRole: z.string(),
      action: z.string(),
      targetType: z.string(),
      targetId: z.string().nullable(),
      before: z.unknown().nullable(),
      after: z.unknown().nullable(),
      reason: z.string().nullable(),
      sealed: z.boolean(),
    }),
  ),
  handler: async ({ db, query, page: p }) => {
    const rows = await db.adminAudit.findMany({
      where: {
        ...(query.actorUserId && { actorUserId: query.actorUserId }),
        ...(query.action && { action: { contains: query.action, mode: 'insensitive' } }),
        ...(query.targetType && { targetType: query.targetType }),
        ...((query.from || query.to) && {
          occurredAt: {
            ...(query.from && { gte: new Date(`${query.from}T00:00:00+05:30`) }),
            ...(query.to && { lt: new Date(new Date(`${query.to}T00:00:00+05:30`).getTime() + 86_400_000) }),
          },
        }),
      },
      orderBy: { id: 'desc' },
      select: {
        id: true,
        occurredAt: true,
        actorUserId: true,
        actorRole: true,
        action: true,
        targetType: true,
        targetId: true,
        before: true,
        after: true,
        reason: true,
        sealedAt: true,
      },
      ...cursorArgs(p),
    });
    return page(
      rows.map(({ sealedAt, ...r }) => ({ ...r, sealed: !!sealedAt })),
      p.take,
    );
  },
});
