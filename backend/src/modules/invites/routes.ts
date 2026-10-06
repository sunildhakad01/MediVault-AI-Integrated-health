// /api/v1/invites — provisioning of staff, clinicians and administrators
// (brief §3.3: privileged roles are invited, never self-registered).
import { randomInt } from 'node:crypto';
import type { Request, Response } from 'express';
import { z } from 'zod';
import type { PrismaClient } from '@prisma/client';
import prismaClient from '../../config/prisma.js';
import { hashSecret, passwordProblem } from '../../platform/auth/credentials.ts';
import { actorOf, authenticator, requireStepUp } from '../../platform/auth/http.ts';
import { createInvite, findLiveInvite, mayInvite, normaliseEmail } from '../../platform/auth/invites.ts';
import { PLATFORM_ROLES, STAFF_ROLES } from '../../platform/auth/policy.ts';
import { startInvitedSession } from '../auth/routes.ts';
import { queueInviteEmail } from '../../platform/outbox/outbox.ts';

const db = prismaClient as unknown as PrismaClient;
const auth = authenticator(db);
import { guardedRouter, policy, type InputSchemas } from '../../platform/http/policy.ts';
import { Id } from '../../platform/http/route.ts';
import { applyContext } from '../../platform/db/rls.ts';

export const invitesRouter = guardedRouter('backend/src/modules/invites/routes.ts');
// Each route declares its input; the policy layer checks it strictly after the guard.
const invitationLink = (input: InputSchemas) =>
  policy({ public: 'invitation link: look up and accept a single-use invitation token', tx: false, input });
const sessionGuarded = (input: InputSchemas) =>
  policy({ selfGuarded: 'session guard + invitation scope checks (mayInvite) in the handler chain', input });
const ListQuery = z.strictObject({ hospitalId: Id.optional() });
const InviteParams = z.strictObject({ id: Id });
const ExistingBody = z.strictObject({ token: z.string().min(40).max(64) });

const ok = (res: Response, data: unknown, status = 200) => res.status(status).json({ success: true, data });
const fail = (res: Response, status: number, code: string, message: string) =>
  res.status(status).json({ success: false, error: { code, message }, message });

function parse<T extends z.ZodType>(schema: T, req: Request, res: Response): z.infer<T> | null {
  const result = schema.safeParse(req.body);
  if (result.success) return result.data;
  fail(res, 400, 'VALIDATION_FAILED', result.error.issues[0]?.message ?? 'Invalid request');
  return null;
}

const ROLES = [
  'doctor',
  'nurse',
  'receptionist',
  'billing_staff',
  'pharmacist',
  'lab_technician',
  'hospital_admin',
  'platform_admin',
  'super_admin',
] as const;

const CreateBody = z.strictObject({
  email: z.email().max(254),
  role: z.enum(ROLES),
  hospitalId: z.string().min(1).max(64).nullable().optional(),
  fullName: z.string().trim().min(1).max(200).optional(),
});

invitesRouter.post(
  '/',
  sessionGuarded({ summary: 'Invite a staff member or administrator (fresh step-up)', body: CreateBody }),
  auth(),
  requireStepUp,
  async (req, res) => {
    const body = parse(CreateBody, req, res);
    if (!body) return;
    const actor = actorOf(req);
    const hospitalId = PLATFORM_ROLES.includes(body.role) ? null : (body.hospitalId ?? actor.activeHospitalId);
    if (!(await mayInvite(db, actor, body.role, hospitalId)))
      return fail(res, 403, 'FORBIDDEN', 'You cannot invite this role here');
    if (hospitalId) {
      const hospital = await db.hospital.findUnique({ where: { id: hospitalId }, select: { status: true } });
      if (hospital?.status !== 'approved')
        return fail(res, 409, 'HOSPITAL_NOT_APPROVED', 'The hospital must be approved first');
    }
    const created = await db.$transaction((tx) =>
      createInvite(tx, {
        email: body.email,
        role: body.role,
        hospitalId,
        invitedBy: actor.userId,
        fullName: body.fullName ?? null,
      }),
    );
    // Outbox: the worker sends it (retrying on failure); the token is sealed at rest.
    await queueInviteEmail(db, created.token, normaliseEmail(body.email), body.role, hospitalId);
    return ok(res, { id: created.id, expiresAt: created.expiresAt }, 201);
  },
);

/** The independent practice's owning doctor sees its invitations (decision 2026-10-06). */
const ownsPractice = async (userId: string, hospitalId: string) =>
  (await db.hospital.count({ where: { id: hospitalId, kind: 'INDEPENDENT_PRACTICE', ownerDoctor: { userId } } })) === 1;

invitesRouter.get(
  '/',
  sessionGuarded({ summary: 'Invitations I may see', query: ListQuery }),
  auth(),
  async (req, res) => {
    const actor = actorOf(req);
    let where;
    if (PLATFORM_ROLES.includes(actor.role))
      where = req.query.hospitalId ? { hospitalId: String(req.query.hospitalId) } : {};
    else if (actor.role === 'hospital_admin' && actor.activeHospitalId) where = { hospitalId: actor.activeHospitalId };
    else if (
      actor.role === 'doctor' &&
      actor.activeHospitalId &&
      (await ownsPractice(actor.userId, actor.activeHospitalId))
    )
      where = { hospitalId: actor.activeHospitalId };
    else return fail(res, 403, 'FORBIDDEN', 'Insufficient permissions');
    const rows = await db.userInvite.findMany({
      where: { ...where, acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
      select: { id: true, email: true, role: true, hospitalId: true, fullName: true, expiresAt: true, createdAt: true },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return ok(res, rows);
  },
);

invitesRouter.post(
  '/:id/revoke',
  sessionGuarded({ summary: 'Revoke a pending invitation', params: InviteParams }),
  auth(),
  async (req, res) => {
    const actor = actorOf(req);
    const invite = await db.userInvite.findUnique({
      where: { id: String(req.params.id) },
      select: { id: true, role: true, hospitalId: true, acceptedAt: true },
    });
    if (!invite || !(await mayInvite(db, actor, invite.role, invite.hospitalId)))
      return fail(res, 404, 'NOT_FOUND', 'Invite not found');
    if (invite.acceptedAt) return fail(res, 409, 'ALREADY_ACCEPTED', 'This invite was already accepted');
    await db.userInvite.update({ where: { id: invite.id }, data: { revokedAt: new Date() } });
    return ok(res, { revoked: true });
  },
);

// Token lookups use POST so the token never appears in a URL or access log.
const TokenBody = z.strictObject({ token: z.string().min(40).max(64) });

invitesRouter.post(
  '/lookup',
  invitationLink({ summary: 'Look up an invitation by its token', body: TokenBody }),
  async (req, res) => {
    const body = parse(TokenBody, req, res);
    if (!body) return;
    const invite = await findLiveInvite(db, body.token);
    if (!invite) return fail(res, 404, 'INVITE_INVALID', 'This invitation is invalid or has expired');
    const existing = await db.user.findFirst({
      where: { email: { equals: invite.email, mode: 'insensitive' } },
      select: { userId: true },
    });
    return ok(res, {
      email: invite.email,
      role: invite.role,
      hospital: invite.hospital ? { name: invite.hospital.name } : null,
      fullName: invite.fullName,
      expiresAt: invite.expiresAt,
      existingAccount: existing !== null,
    });
  },
);

const AcceptBody = z.strictObject({
  token: z.string().min(40).max(64),
  password: z.string().max(128),
  firstName: z.string().trim().min(1).max(100).optional(),
  lastName: z.string().trim().max(100).optional(),
});

const newUserId = () => `MV-IND-${randomInt(0, 0xffffff).toString(16).toUpperCase().padStart(6, '0')}`;

invitesRouter.post(
  '/accept',
  invitationLink({ summary: 'Accept an invitation and create the account', body: AcceptBody }),
  async (req, res) => {
    const body = parse(AcceptBody, req, res);
    if (!body) return;
    const preview = await findLiveInvite(db, body.token);
    if (!preview) return fail(res, 404, 'INVITE_INVALID', 'This invitation is invalid or has expired');
    const problem = passwordProblem(body.password, preview.email);
    if (problem) return fail(res, 400, 'WEAK_PASSWORD', problem);
    const passwordHash = await hashSecret(body.password);
    const [first, ...rest] = (preview.fullName ?? '').split(' ');

    const outcome = await db.$transaction(async (tx) => {
      const invite = await findLiveInvite(tx, body.token);
      if (!invite) return { error: 'invalid' as const };
      // The invited hospital's rows (doctor invites, staff records) are tenant data.
      await applyContext(tx, { hospitalId: invite.hospitalId });
      const exists = await tx.user.findFirst({
        where: { email: { equals: invite.email, mode: 'insensitive' } },
        select: { userId: true },
      });
      if (exists) return { error: 'exists' as const };
      const claimed = await tx.userInvite.updateMany({
        where: { id: invite.id, acceptedAt: null, revokedAt: null },
        data: { acceptedAt: new Date() },
      });
      if (claimed.count !== 1) return { error: 'invalid' as const };
      const user = await tx.user.create({
        data: {
          userId: newUserId(),
          role: invite.role,
          email: invite.email,
          isEmailVerified: true,
          passwordHash,
          passwordChangedAt: new Date(),
          firstName: body.firstName ?? (first || null),
          lastName: body.lastName ?? (rest.join(' ') || null),
        },
        select: { userId: true, role: true },
      });
      await tx.userInvite.update({ where: { id: invite.id }, data: { acceptedUserId: user.userId } });
      if (invite.hospitalId) {
        await tx.hospitalMembership.create({
          data: { userId: user.userId, hospitalId: invite.hospitalId, role: invite.role },
        });
        // Attach profiles the hospital already created for this person.
        if (invite.role === 'doctor') {
          await tx.doctor.updateMany({
            where: {
              email: { equals: invite.email, mode: 'insensitive' },
              hospitalId: invite.hospitalId,
              userId: null,
            },
            data: { userId: user.userId },
          });
          await tx.doctorInvite.updateMany({
            where: {
              email: { equals: invite.email, mode: 'insensitive' },
              hospitalId: invite.hospitalId,
              status: 'pending',
            },
            data: { status: 'accepted' },
          });
        } else if (STAFF_ROLES.includes(invite.role)) {
          await tx.hospitalStaff.updateMany({
            where: {
              email: { equals: invite.email, mode: 'insensitive' },
              hospitalId: invite.hospitalId,
              userId: null,
            },
            data: { userId: user.userId },
          });
        } else if (invite.role === 'hospital_admin') {
          await tx.hospital.updateMany({
            where: { id: invite.hospitalId, adminUserId: null },
            data: { adminUserId: user.userId },
          });
        }
      }
      return { user, hospitalId: invite.hospitalId };
    });

    if ('error' in outcome) {
      return outcome.error === 'exists'
        ? fail(
            res,
            409,
            'ACCOUNT_EXISTS',
            'An account already uses this email — sign in and accept the invitation from your account',
          )
        : fail(res, 404, 'INVITE_INVALID', 'This invitation is invalid or has expired');
    }
    const next = await startInvitedSession(req, res, outcome.user, outcome.hospitalId);
    return ok(res, { userId: outcome.user.userId, next }, 201);
  },
);

// An existing staff account accepting a second hospital's invitation.
invitesRouter.post(
  '/accept-existing',
  sessionGuarded({ summary: 'Accept an invitation with an existing account (fresh step-up)', body: ExistingBody }),
  auth(),
  requireStepUp,
  async (req, res) => {
    const body = parse(ExistingBody, req, res);
    if (!body) return;
    const actor = actorOf(req);
    const result = await db.$transaction(async (tx) => {
      const invite = await findLiveInvite(tx, body.token);
      if (!invite || !invite.hospitalId) return null;
      await applyContext(tx, { hospitalId: invite.hospitalId });
      const me = await tx.user.findUniqueOrThrow({
        where: { userId: actor.userId },
        select: { email: true, role: true },
      });
      if (!me.email || normaliseEmail(me.email) !== invite.email || me.role !== invite.role) return null;
      const claimed = await tx.userInvite.updateMany({
        where: { id: invite.id, acceptedAt: null, revokedAt: null },
        data: { acceptedAt: new Date(), acceptedUserId: actor.userId },
      });
      if (claimed.count !== 1) return null;
      await tx.hospitalMembership.upsert({
        where: { userId_hospitalId: { userId: actor.userId, hospitalId: invite.hospitalId } },
        create: { userId: actor.userId, hospitalId: invite.hospitalId, role: invite.role },
        update: { status: 'ACTIVE', role: invite.role, endedAt: null },
      });
      return invite.hospitalId;
    });
    if (!result)
      return fail(res, 404, 'INVITE_INVALID', 'This invitation is invalid, expired or addressed to another account');
    return ok(res, { hospitalId: result });
  },
);
