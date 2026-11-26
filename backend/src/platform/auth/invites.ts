// Provisioning of every non-patient account (brief §3.3): an authorised admin
// invites an email for one role (and hospital); the link is single-use, valid
// 72 h, and the invitee sets a password; opening the e-mailed link verifies that device.
import { randomBytes } from 'node:crypto';
import type { Prisma, PrismaClient, Role } from '@prisma/client';
import { ADMIN_ROLES, PLATFORM_ROLES, STAFF_ROLES, invitableRoles } from './policy.ts';
import { hashToken } from './sessions.ts';

export const INVITE_TTL_MS = 72 * 3_600_000;

export interface InviteRequest {
  email: string;
  role: Role;
  hospitalId: string | null;
  invitedBy: string | null;
  source?: 'admin' | 'hospital_application' | 'practice_application';
  fullName?: string | null;
}

export const normaliseEmail = (email: string) => email.trim().toLowerCase();

/** The link carries the token in the fragment so it never reaches server logs or Referer headers. */
export const inviteLink = (token: string) =>
  `${process.env.FRONTEND_URL || 'http://localhost:3000'}/invite/accept#token=${token}`;

/** Creates an invite (superseding earlier pending ones for the same email/hospital/role). */
export async function createInvite(
  tx: Prisma.TransactionClient,
  req: InviteRequest,
): Promise<{ id: string; token: string; expiresAt: Date }> {
  const email = normaliseEmail(req.email);
  const isPlatform = PLATFORM_ROLES.includes(req.role);
  if (req.role === 'patient')
    throw Object.assign(new Error('Patients register themselves'), { statusCode: 400, code: 'INVALID_ROLE' });
  if (isPlatform !== (req.hospitalId === null)) {
    throw Object.assign(
      new Error(isPlatform ? 'Platform roles are not hospital-scoped' : 'A hospital is required for this role'),
      { statusCode: 400, code: 'INVALID_SCOPE' },
    );
  }
  await tx.userInvite.updateMany({
    where: { email, hospitalId: req.hospitalId, role: req.role, acceptedAt: null, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + INVITE_TTL_MS);
  const invite = await tx.userInvite.create({
    data: {
      tokenHash: hashToken(token),
      email,
      role: req.role,
      hospitalId: req.hospitalId,
      invitedBy: req.invitedBy,
      source: req.source ?? 'admin',
      fullName: req.fullName ?? null,
      expiresAt,
    },
    select: { id: true },
  });
  return { id: invite.id, token, expiresAt };
}

/** Finds a usable invite by its token (not accepted, not revoked, not expired). */
export async function findLiveInvite(db: PrismaClient | Prisma.TransactionClient, token: unknown) {
  if (typeof token !== 'string' || token.length < 40 || token.length > 64) return null;
  const invite = await db.userInvite.findUnique({
    where: { tokenHash: hashToken(token) },
    include: { hospital: { select: { id: true, name: true, status: true } } },
  });
  if (!invite || invite.acceptedAt || invite.revokedAt || invite.expiresAt.getTime() <= Date.now()) return null;
  return invite;
}

/**
 * Checks that `actor` may invite `role` into `hospitalId`. Hospital admins may
 * only invite into a hospital where they hold an active admin membership.
 */
export async function mayInvite(
  db: PrismaClient,
  actor: { userId: string; role: Role },
  role: Role,
  hospitalId: string | null,
): Promise<boolean> {
  if (actor.role === 'doctor') return mayInviteToOwnPractice(db, actor.userId, role, hospitalId);
  if (!invitableRoles(actor.role).includes(role)) return false;
  if (actor.role !== 'hospital_admin') return true;
  if (!hospitalId) return false;
  const m = await db.hospitalMembership.findFirst({
    where: { userId: actor.userId, hospitalId, role: 'hospital_admin', status: 'ACTIVE' },
    select: { id: true },
  });
  return m !== null;
}

/** Roles the owner of an independent practice may invite: non-clinician and nursing staff, never doctors. */
export const PRACTICE_OWNER_INVITABLE: readonly Role[] = STAFF_ROLES.filter((r) => r !== 'doctor');

/** The owner of an independent practice invites its staff (decision 2026-10-06). */
async function mayInviteToOwnPractice(db: PrismaClient, userId: string, role: Role, hospitalId: string | null) {
  if (!hospitalId || !PRACTICE_OWNER_INVITABLE.includes(role)) return false;
  const owned = await db.hospital.count({
    where: { id: hospitalId, kind: 'INDEPENDENT_PRACTICE', ownerDoctor: { userId } },
  });
  return owned === 1;
}

/**
 * Whether `actor` may administer `target`'s account (revoke
 * sessions, deactivate). Platform admins manage everyone except super admins;
 * hospital admins manage staff of their active hospital.
 */
export async function mayManageUser(
  db: PrismaClient,
  actor: { userId: string; role: Role; activeHospitalId: string | null },
  targetUserId: string,
): Promise<boolean> {
  if (actor.userId === targetUserId) return false;
  const target = await db.user.findUnique({ where: { userId: targetUserId }, select: { role: true } });
  if (!target) return false;
  if (actor.role === 'super_admin') return true;
  if (actor.role === 'platform_admin') return target.role !== 'super_admin';
  if (actor.role !== 'hospital_admin' || !actor.activeHospitalId) return false;
  if (!STAFF_ROLES.includes(target.role) && target.role !== 'hospital_admin') return false;
  if (ADMIN_ROLES.includes(target.role) && target.role !== 'hospital_admin') return false;
  const [mine, theirs] = await Promise.all([
    db.hospitalMembership.findFirst({
      where: { userId: actor.userId, hospitalId: actor.activeHospitalId, role: 'hospital_admin', status: 'ACTIVE' },
      select: { id: true },
    }),
    db.hospitalMembership.findFirst({
      where: { userId: targetUserId, hospitalId: actor.activeHospitalId },
      select: { id: true },
    }),
  ]);
  return mine !== null && theirs !== null;
}
