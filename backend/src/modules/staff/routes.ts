// /api/v1/staff — non-clinician staff of the active hospital. Adding someone
// creates the staff record and a single-use invite (72 h) in the request
// transaction; the invitation e-mail goes out through the outbox after commit.
// Contact details are the invite's identity and cannot be edited afterwards
// (re-invite instead). Changes are recorded in the admin audit with before/after.
import { z } from 'zod';
import type { Prisma, StaffRole } from '@prisma/client';
import { guardedRouter } from '../../platform/http/policy.ts';
import { cursorArgs, HHMM, Id, Iso, page, Phone, route } from '../../platform/http/route.ts';
import { conflict, notFound } from '../../platform/http/errors.ts';
import { adminActorOf, recordAdmin } from '../../platform/audit/admin.ts';
import { createInvite, normaliseEmail } from '../../platform/auth/invites.ts';
import { revokeAllForUser } from '../../platform/auth/sessions.ts';
import { queueInviteEmail } from '../../platform/outbox/outbox.ts';
import { hhmmToMinutes, minutesToHhmm } from '../../platform/time/zoned.ts';

export const staffRouter = guardedRouter('backend/src/modules/staff/routes.ts');

const ROLES = ['receptionist', 'nurse', 'lab_technician', 'billing_staff', 'pharmacist'] as const;
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;

const Staff = z.object({
  id: z.string(),
  fullName: z.string(),
  role: z.enum(ROLES),
  phone: z.string(),
  email: z.string().nullable(),
  department: z.string().nullable(),
  shiftStart: z.string().nullable(),
  shiftEnd: z.string().nullable(),
  workingDays: z.array(z.string()),
  isActive: z.boolean(),
  hasAccount: z.boolean(),
  createdAt: Iso,
  version: z.number().int(),
});
const select = {
  id: true,
  fullName: true,
  role: true,
  phone: true,
  email: true,
  department: true,
  shiftStartMinute: true,
  shiftEndMinute: true,
  workingDays: true,
  isActive: true,
  userId: true,
  createdAt: true,
  version: true,
} as const satisfies Prisma.HospitalStaffSelect;
type Row = Prisma.HospitalStaffGetPayload<{ select: typeof select }>;
const view = ({ shiftStartMinute, shiftEndMinute, userId, workingDays, ...s }: Row) => ({
  ...s,
  shiftStart: shiftStartMinute === null ? null : minutesToHhmm(shiftStartMinute),
  shiftEnd: shiftEndMinute === null ? null : minutesToHhmm(shiftEndMinute),
  workingDays: Array.isArray(workingDays) ? (workingDays as string[]) : [],
  hasAccount: !!userId,
});

const member = { action: 'staff.manage', resource: ['staff', 'params.staffId'] } as {
  action: 'staff.manage';
  resource: ['staff', string];
};
const StaffParams = z.strictObject({ staffId: Id });

async function load(db: Prisma.TransactionClient, id: string, hospitalId: string) {
  const row = await db.hospitalStaff.findFirst({ where: { id, hospitalId, deletedAt: null }, select });
  if (!row) throw notFound('Staff member');
  return row;
}

route(staffRouter, {
  method: 'GET',
  path: '/',
  summary: 'Staff of the active hospital',
  action: 'staff.read',
  resource: 'tenant',
  paginated: true,
  query: z.strictObject({ role: z.enum(ROLES).optional(), active: z.enum(['true', 'false']).optional() }),
  response: z.array(Staff),
  handler: async ({ db, actor, query, page: p }) => {
    const rows = await db.hospitalStaff.findMany({
      where: {
        hospitalId: actor?.activeHospitalId as string,
        deletedAt: null,
        ...(query.role && { role: query.role }),
        ...(query.active && { isActive: query.active === 'true' }),
      },
      orderBy: [{ fullName: 'asc' }, { id: 'asc' }],
      select,
      ...cursorArgs(p),
    });
    return page(rows.map(view), p.take);
  },
});

route(staffRouter, {
  method: 'POST',
  path: '/',
  summary: 'Add a staff member and send them a sign-in invitation',
  action: 'staff.manage',
  resource: 'tenant',
  idempotent: true,
  body: z.strictObject({
    fullName: z.string().trim().min(2).max(200),
    role: z.enum(ROLES),
    phone: Phone,
    email: z.email().max(254),
    department: z.string().trim().max(100).optional(),
    shiftStart: HHMM.optional(),
    shiftEnd: HHMM.optional(),
    workingDays: z.array(z.enum(DAYS)).max(7).optional(),
  }),
  response: Staff.extend({ inviteExpiresAt: Iso }),
  handler: async ({ db, req, actor, body }) => {
    const hospitalId = actor?.activeHospitalId as string;
    const email = normaliseEmail(body.email);
    const [emailTaken, phoneTaken] = await Promise.all([
      db.user.count({ where: { email } }),
      db.user.count({ where: { mobile: body.phone } }),
    ]);
    if (emailTaken) throw conflict('EMAIL_IN_USE', 'An account with this e-mail already exists');
    if (phoneTaken) throw conflict('PHONE_IN_USE', 'An account with this phone number already exists');

    const staff = await db.hospitalStaff.create({
      data: {
        hospitalId,
        userId: null,
        fullName: body.fullName,
        role: body.role,
        phone: body.phone,
        email,
        department: body.department ?? null,
        shiftStartMinute: body.shiftStart ? hhmmToMinutes(body.shiftStart) : null,
        shiftEndMinute: body.shiftEnd ? hhmmToMinutes(body.shiftEnd) : null,
        workingDays: body.workingDays ?? [],
      },
      select,
    });
    const invite = await createInvite(db, {
      email,
      role: body.role,
      hospitalId,
      invitedBy: actor?.userId as string,
      fullName: body.fullName,
    });
    await queueInviteEmail(db, invite.token, email, body.role, hospitalId);
    await recordAdmin(db, adminActorOf(req), {
      action: 'staff.invite',
      targetType: 'hospital_staff',
      targetId: staff.id,
      after: { role: body.role, fullName: body.fullName },
    });
    return { ...view(staff), inviteExpiresAt: invite.expiresAt };
  },
});

route(staffRouter, {
  method: 'PUT',
  path: '/:staffId',
  summary: 'Change role, department or shift (contact details are fixed by the invite)',
  ...member,
  params: StaffParams,
  body: z.strictObject({
    version: z.number().int().min(1),
    fullName: z.string().trim().min(2).max(200).optional(),
    role: z.enum(ROLES).optional(),
    department: z.string().trim().max(100).nullable().optional(),
    shiftStart: HHMM.nullable().optional(),
    shiftEnd: HHMM.nullable().optional(),
    workingDays: z.array(z.enum(DAYS)).max(7).optional(),
  }),
  response: Staff,
  handler: async ({ db, req, actor, params, body }) => {
    const hospitalId = actor?.activeHospitalId as string;
    const before = await load(db, params.staffId, hospitalId);
    const { version, shiftStart, shiftEnd, ...rest } = body;
    const data: Prisma.HospitalStaffUpdateManyMutationInput = {
      ...rest,
      ...(shiftStart !== undefined && { shiftStartMinute: shiftStart ? hhmmToMinutes(shiftStart) : null }),
      ...(shiftEnd !== undefined && { shiftEndMinute: shiftEnd ? hhmmToMinutes(shiftEnd) : null }),
      version: { increment: 1 },
    };
    const { count } = await db.hospitalStaff.updateMany({ where: { id: before.id, version }, data });
    if (!count) throw conflict('STALE_VERSION', 'This staff record was changed elsewhere. Reload and try again.');

    const roleChanged = body.role !== undefined && body.role !== before.role && before.userId;
    if (roleChanged && before.userId) {
      await db.hospitalMembership.updateMany({
        where: { userId: before.userId, hospitalId },
        data: { role: body.role as StaffRole },
      });
      await db.user.update({ where: { userId: before.userId }, data: { role: body.role as StaffRole } });
      // The old sessions carry the old role.
      await revokeAllForUser(db, before.userId, 'role_changed');
    }
    const after = await load(db, before.id, hospitalId);
    await recordAdmin(db, adminActorOf(req), {
      action: 'staff.update',
      targetType: 'hospital_staff',
      targetId: before.id,
      before: view(before),
      after: view(after),
    });
    return view(after);
  },
});

for (const active of [false, true]) {
  route(staffRouter, {
    method: 'POST',
    path: active ? '/:staffId/reactivate' : '/:staffId/deactivate',
    summary: active ? 'Reactivate a staff member' : 'Deactivate a staff member (signs them out everywhere)',
    ...member,
    params: StaffParams,
    status: 200,
    response: Staff,
    handler: async ({ db, req, actor, params }) => {
      const hospitalId = actor?.activeHospitalId as string;
      const before = await load(db, params.staffId, hospitalId);
      if (before.isActive === active) throw conflict('NO_CHANGE', active ? 'Already active' : 'Already inactive');
      await db.hospitalStaff.update({
        where: { id: before.id },
        data: { isActive: active, version: { increment: 1 } },
      });
      if (before.userId) {
        await db.hospitalMembership.updateMany({
          where: { userId: before.userId, hospitalId },
          data: active ? { status: 'ACTIVE', endedAt: null } : { status: 'ENDED', endedAt: new Date() },
        });
        const remaining = await db.hospitalMembership.count({ where: { userId: before.userId, status: 'ACTIVE' } });
        // The account is usable while the person works at any hospital.
        await db.user.update({ where: { userId: before.userId }, data: { isActive: remaining > 0 } });
        if (!active) await revokeAllForUser(db, before.userId, 'staff_deactivated');
      }
      await recordAdmin(db, adminActorOf(req), {
        action: active ? 'staff.reactivate' : 'staff.deactivate',
        targetType: 'hospital_staff',
        targetId: before.id,
        before: { isActive: before.isActive },
        after: { isActive: active },
      });
      return view(await load(db, before.id, hospitalId));
    },
  });
}
