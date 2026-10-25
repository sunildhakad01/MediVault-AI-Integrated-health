// /api/v1/auth — the single authentication system (brief §3.3, Phase 3).
import { resolveWorkspace } from '../../platform/authz/workspace.ts';
import { isPrescriber } from '../../platform/authz/engine.ts';
import { randomBytes, randomInt } from 'node:crypto';
import type { Request, Response } from 'express';
import { z } from 'zod';
import type { OtpType, PrismaClient, Role } from '@prisma/client';
import prismaClient from '../../config/prisma.js';
import { logger } from '../../platform/log/logger.ts';
import {
  burnVerification,
  hashSecret,
  passwordProblem,
  pinProblem,
  verifySecret,
} from '../../platform/auth/credentials.ts';
import {
  actorOf,
  authenticator,
  clearSessionCookies,
  csrfFor,
  readCookie,
  requireStepUp,
  setSessionCookies,
} from '../../platform/auth/http.ts';
import { mayManageUser } from '../../platform/auth/invites.ts';
import { open, seal } from '../../platform/crypto/secretbox.ts';
import {
  beginTotpEnrolment,
  consumeRecoveryCode,
  disableMfa,
  hasConfirmedTotp,
  issueRecoveryCodes,
  verifyTotp,
} from '../../platform/auth/mfa.ts';
import { consumeOtp, issueOtp, redeemTicket, ticketFor } from '../../platform/auth/otp.ts';
import {
  isPatient,
  legacyUserType,
  mfaMandatory,
  stepUpMs,
  timeoutsFor,
  usesPassword,
} from '../../platform/auth/policy.ts';
import {
  createSession,
  hashToken,
  hasRecentStepUp,
  listSessions,
  revokeAllForUser,
  revokeSession,
  rotateSession,
  unlockSession,
  type SessionView,
} from '../../platform/auth/sessions.ts';
import { attemptAllowed, loginBlocked, recordLoginFailure, recordLoginSuccess } from '../../platform/auth/throttle.ts';
import { deliverOtp, maskContact, sendNotice } from './delivery.ts';

const db = prismaClient as unknown as PrismaClient;
const auth = authenticator(db);
import { guardedRouter, policy, type InputSchemas } from '../../platform/http/policy.ts';

export const authRouter = guardedRouter('backend/src/modules/auth/routes.ts');
// Sign-in, registration and reset steps are anonymous by nature; everything else
// runs the stage-aware session guard (auth({ stages })) in its own handler chain.
// Each route declares its input; the policy layer checks it strictly after the guard.
const signInFlow = (input: InputSchemas) =>
  policy({ public: 'authentication flow: sign-in, registration, PIN/password reset, sign-out', tx: false, input });
const sessionGuarded = (input: InputSchemas) =>
  policy({
    selfGuarded: 'session-stage guard in the handler chain (OTP / MFA-pending sessions reach their next step)',
    input,
  });
const SessionIdParams = z.strictObject({ id: z.uuid() });
const UserIdParams = z.strictObject({ userId: z.string().min(1).max(64) });

// ── helpers ──────────────────────────────────────────────────────────────────

const ok = (res: Response, data: unknown, status = 200) => res.status(status).json({ success: true, data });
const fail = (res: Response, status: number, code: string, message: string) =>
  res.status(status).json({ success: false, error: { code, message }, message });
const invalidCredentials = (res: Response) =>
  fail(res, 401, 'INVALID_CREDENTIALS', 'The details you entered are incorrect');
const tooMany = (res: Response) =>
  fail(res, 429, 'TOO_MANY_ATTEMPTS', 'Too many attempts. Please wait and try again later.');

function parse<T extends z.ZodType>(schema: T, req: Request, res: Response): z.infer<T> | null {
  const result = schema.safeParse(req.body);
  if (result.success) return result.data;
  fail(res, 400, 'VALIDATION_FAILED', result.error.issues[0]?.message ?? 'Invalid request');
  return null;
}

const clientIp = (req: Request) => req.ip ?? req.socket.remoteAddress ?? 'unknown';
const userAgent = (req: Request) => req.get('user-agent')?.slice(0, 200) ?? null;

const Identifier = z.string().trim().min(3).max(254);
const Code = z.string().regex(/^\d{6}$/, 'Enter the 6-digit code');
const Handle = z.string().min(5).max(80);
const Ticket = z.string().min(10).max(200);
const Name = z.string().trim().min(1).max(100);

function normaliseIdentifier(raw: string): { email: string } | { mobile: string } | { userId: string } | null {
  const v = raw.trim();
  if (/^MV-[A-Z]{3}-[0-9A-F]{6}$/i.test(v)) return { userId: v.toUpperCase() };
  if (v.includes('@')) return z.email().safeParse(v).success ? { email: v.toLowerCase() } : null;
  const digits = v.replace(/[\s-]/g, '');
  if (/^[6-9]\d{9}$/.test(digits)) return { mobile: `+91${digits}` };
  if (/^\+\d{10,15}$/.test(digits)) return { mobile: digits };
  return null;
}

async function findUser(identifier: string) {
  const where = normaliseIdentifier(identifier);
  if (!where) return null;
  const key = 'email' in where ? { email: { equals: where.email, mode: 'insensitive' as const } } : where;
  return db.user.findFirst({ where: { ...key, deletedAt: null } });
}

async function history(
  userId: string,
  identifier: string,
  req: Request,
  success: boolean,
  failureReason: string | null,
) {
  await db.loginHistory.create({
    data: {
      userId,
      identifier: identifier.slice(0, 254),
      ipAddress: clientIp(req),
      userAgent: userAgent(req),
      success,
      failureReason,
    },
  });
}

// Device identification: a random, HttpOnly, long-lived cookie. Its hash keys
// a user_devices row; patients confirm a new device with an OTP.
const DEVICE_COOKIE = '__Host-mv_dev';
async function deviceFor(req: Request, res: Response, userId: string) {
  let raw = readCookie(req, DEVICE_COOKIE);
  if (!raw || !/^[A-Za-z0-9_-]{43}$/.test(raw)) {
    raw = randomBytes(32).toString('base64url');
    res.cookie(DEVICE_COOKIE, raw, {
      path: '/',
      secure: true,
      sameSite: 'lax',
      httpOnly: true,
      maxAge: 400 * 86_400_000,
    });
  }
  const deviceHash = hashToken(raw);
  return db.userDevice.upsert({
    where: { userId_deviceHash: { userId, deviceHash } },
    create: { userId, deviceHash, label: userAgent(req) },
    update: { lastSeenAt: new Date() },
  });
}
const deviceTrusted = (d: { verifiedAt: Date | null; revokedAt: Date | null }) =>
  d.verifiedAt !== null && d.revokedAt === null;

async function activeMemberships(userId: string) {
  return db.hospitalMembership.findMany({
    where: { userId, status: 'ACTIVE' },
    select: { hospitalId: true, role: true, hospital: { select: { name: true, status: true } } },
    orderBy: { createdAt: 'asc' },
  });
}

function startSession(res: Response, token: string, session: SessionView) {
  return setSessionCookies(res, token, session);
}

// ── sign-in ──────────────────────────────────────────────────────────────────

const LoginBody = z.strictObject({ identifier: Identifier, secret: z.string().min(1).max(128) });

authRouter.post(
  '/login',
  signInFlow({ summary: 'Sign in with an identifier and a PIN or password', body: LoginBody }),
  async (req, res) => {
    const body = parse(LoginBody, req, res);
    if (!body) return;
    const ip = clientIp(req);
    if (await loginBlocked(body.identifier, ip)) return tooMany(res);

    const user = await findUser(body.identifier);
    if (!user || !user.isActive || user.isBlocked) {
      await burnVerification(body.secret);
      await recordLoginFailure(db, body.identifier, ip, null);
      return invalidCredentials(res);
    }
    if (user.lockedUntil && user.lockedUntil.getTime() > Date.now()) {
      await burnVerification(body.secret);
      await recordLoginFailure(db, body.identifier, ip, null);
      return tooMany(res);
    }

    const staff = usesPassword(user.role);
    if (staff && !user.passwordHash) {
      // Pre-Phase-3 staff accounts only have a PIN. A correct PIN proves nothing
      // strong enough to set a password: they must reset it through their email.
      const legacy = await verifySecret(body.secret, user.pinHash);
      if (!legacy.ok) {
        await recordLoginFailure(db, body.identifier, ip, user.userId);
        await history(user.userId, body.identifier, req, false, 'invalid_credentials');
        return invalidCredentials(res);
      }
      await recordLoginSuccess(db, body.identifier, user.userId, ip);
      await history(user.userId, body.identifier, req, false, 'password_setup_required');
      return ok(res, { next: 'PASSWORD_SETUP_REQUIRED' });
    }

    const check = await verifySecret(body.secret, staff ? user.passwordHash : user.pinHash);
    if (!check.ok) {
      await recordLoginFailure(db, body.identifier, ip, user.userId);
      await history(user.userId, body.identifier, req, false, 'invalid_credentials');
      return invalidCredentials(res);
    }
    await recordLoginSuccess(db, body.identifier, user.userId, ip);

    // Existing 4-digit PIN holders must reset (brief §3.3) — via OTP, not here.
    if (!staff && (user.mustResetPin || user.pinLength !== '6' || body.secret.length !== 6)) {
      await history(user.userId, body.identifier, req, false, 'pin_reset_required');
      return ok(res, { next: 'PIN_RESET_REQUIRED' });
    }
    if (check.rehash) {
      const fresh = await hashSecret(body.secret);
      await db.user.update({
        where: { userId: user.userId },
        data: staff ? { passwordHash: fresh } : { pinHash: fresh },
      });
    }

    const device = await deviceFor(req, res, user.userId);
    const base = { userId: user.userId, role: user.role, ip, userAgent: userAgent(req), deviceId: device.id };

    if (!staff) {
      if (!deviceTrusted(device)) {
        const contact = user.mobile ?? user.email;
        if (!contact) return fail(res, 409, 'NO_CONTACT', 'No verified contact on this account; contact support');
        const otp = await issueOtp(db, 'new_device', contact, user.userId);
        if (!otp) return tooMany(res);
        await deliverOtp(contact, otp.code, 'new_device');
        const { token, session } = await createSession(db, { ...base, stage: 'OTP_PENDING' });
        startSession(res, token, session);
        await history(user.userId, body.identifier, req, true, 'otp_pending');
        return ok(res, { next: 'OTP_REQUIRED', otpHandle: otp.handle, sentTo: maskContact(contact) });
      }
      const { token, session } = await createSession(db, { ...base, stage: 'ACTIVE', stepUp: true });
      startSession(res, token, session);
      await history(user.userId, body.identifier, req, true, null);
      return ok(res, { next: 'DONE' });
    }

    const memberships = await activeMemberships(user.userId);
    const activeHospitalId = memberships.length === 1 ? (memberships[0]?.hospitalId ?? null) : null;
    const enrolled = await hasConfirmedTotp(db, user.userId);
    if (enrolled || mfaMandatory(user.role)) {
      const { token, session } = await createSession(db, { ...base, activeHospitalId, stage: 'MFA_PENDING' });
      startSession(res, token, session);
      await history(user.userId, body.identifier, req, true, 'mfa_pending');
      return ok(res, { next: enrolled ? 'MFA_REQUIRED' : 'MFA_ENROLLMENT_REQUIRED' });
    }
    const { token, session } = await createSession(db, { ...base, activeHospitalId, stage: 'ACTIVE', stepUp: true });
    startSession(res, token, session);
    await history(user.userId, body.identifier, req, true, null);
    return ok(res, { next: 'DONE', mfaRecommended: true });
  },
);

const OtpBody = z.strictObject({ otpHandle: Handle, code: Code });

authRouter.post(
  '/login/otp',
  sessionGuarded({ summary: 'Confirm a new device with the one-time code', body: OtpBody }),
  auth({ stages: ['OTP_PENDING'] }),
  async (req, res) => {
    const body = parse(OtpBody, req, res);
    if (!body) return;
    const view = actorOf(req).session;
    const result = await consumeOtp(db, 'new_device', body.otpHandle, body.code);
    if (!result.ok || result.userId !== view.userId) {
      if (!result.ok && result.reason === 'locked') {
        await revokeSession(db, view, 'otp_locked');
        clearSessionCookies(res);
        return tooMany(res);
      }
      return fail(
        res,
        401,
        result.ok ? 'INVALID_CODE' : result.reason === 'expired' ? 'CODE_EXPIRED' : 'INVALID_CODE',
        'That code is not valid',
      );
    }
    if (view.deviceId)
      await db.userDevice.update({ where: { id: view.deviceId }, data: { verifiedAt: new Date(), revokedAt: null } });
    const { token, session } = await rotateSession(db, view, { stage: 'ACTIVE', stepUp: true });
    startSession(res, token, session);
    return ok(res, { next: 'DONE' });
  },
);

const MfaBody = z.union([
  z.strictObject({ code: Code }),
  z.strictObject({ recoveryCode: z.string().trim().min(10).max(20) }),
]);

async function secondFactorOk(userId: string, body: z.infer<typeof MfaBody>): Promise<boolean> {
  return 'code' in body ? verifyTotp(db, userId, body.code) : consumeRecoveryCode(db, userId, body.recoveryCode);
}

authRouter.post(
  '/login/mfa',
  sessionGuarded({ summary: 'Second factor: authenticator or recovery code', body: MfaBody }),
  auth({ stages: ['MFA_PENDING'] }),
  async (req, res) => {
    const body = parse(MfaBody, req, res);
    if (!body) return;
    const view = actorOf(req).session;
    if (!(await hasConfirmedTotp(db, view.userId)))
      return fail(res, 409, 'MFA_ENROLLMENT_REQUIRED', 'Set up your authenticator app first');
    if (!(await attemptAllowed('mfa', view.id, 5))) {
      await revokeSession(db, view, 'mfa_attempts');
      clearSessionCookies(res);
      return tooMany(res);
    }
    if (!(await secondFactorOk(view.userId, body))) return fail(res, 401, 'INVALID_CODE', 'That code is not valid');
    const { token, session } = await rotateSession(db, view, { stage: 'ACTIVE', mfaVerified: true, stepUp: true });
    startSession(res, token, session);
    return ok(res, { next: 'DONE' });
  },
);

authRouter.post('/logout', signInFlow({ summary: 'Sign out this session' }), async (req, res) => {
  const token = readCookie(req, '__Host-mv_sid');
  if (token) {
    const row = await db.authSession.findUnique({
      where: { tokenHash: hashToken(token) },
      select: { id: true, tokenHash: true },
    });
    if (row) await revokeSession(db, row, 'logout');
  }
  clearSessionCookies(res);
  return ok(res, { signedOut: true });
});

// ── draft key (Phase 8.6) ────────────────────────────────────────────────────

/**
 * The key that encrypts this session's drafts and queued writes in the browser. Created on
 * first use, sealed by the KEK in the session row, returned only to that session and never
 * cached. A revoked session can no longer obtain it, so drafts left on a shared device are
 * unreadable after logout. A locked session gets 423 (the unlock prompt) like any request.
 */
authRouter.get(
  '/draft-key',
  sessionGuarded({ summary: "This session's key for encrypting drafts kept on the device" }),
  auth(),
  async (req, res) => {
    const { session } = actorOf(req);
    const context = `draft-key:${session.id}`;
    const row = await db.authSession.findUniqueOrThrow({
      where: { id: session.id },
      select: { draftKeySealed: true, draftKeyId: true },
    });
    let key: Buffer;
    if (row.draftKeySealed && row.draftKeyId) {
      key = open(row.draftKeySealed, context, row.draftKeyId);
    } else {
      key = randomBytes(32);
      const sealed = seal(key, context);
      // Two tabs racing on first use: the first write wins and both read it back.
      const won = await db.authSession.updateMany({
        where: { id: session.id, draftKeySealed: null },
        data: { draftKeySealed: new Uint8Array(sealed.ciphertext), draftKeyId: sealed.keyId },
      });
      if (won.count === 0) {
        const again = await db.authSession.findUniqueOrThrow({
          where: { id: session.id },
          select: { draftKeySealed: true, draftKeyId: true },
        });
        key = open(again.draftKeySealed as Uint8Array, context, again.draftKeyId as string);
      }
    }
    res.setHeader('Cache-Control', 'no-store');
    return ok(res, { key: key.toString('base64'), sessionId: session.id });
  },
);

// ── current session ──────────────────────────────────────────────────────────

authRouter.get(
  '/me',
  sessionGuarded({ summary: 'The current session and account' }),
  auth({ allowLocked: true, stages: ['ACTIVE', 'MFA_PENDING', 'OTP_PENDING'] }),
  async (req, res) => {
    const actor = actorOf(req);
    const view = actor.session;
    const user = await db.user.findUniqueOrThrow({
      where: { userId: actor.userId },
      select: {
        userId: true,
        role: true,
        email: true,
        mobile: true,
        firstName: true,
        lastName: true,
        sessionPinHash: true,
        patient: { select: { id: true } },
        doctor: {
          select: {
            id: true,
            professionType: true,
            specialization: true,
            status: true,
            ownedPractice: { select: { id: true } },
          },
        },
      },
    });
    const [memberships, enrolled, ws] = await Promise.all([
      activeMemberships(actor.userId),
      hasConfirmedTotp(db, actor.userId),
      user.doctor ? resolveWorkspace(db, user.doctor.specialization) : Promise.resolve(null),
    ]);
    const t = timeoutsFor(actor.role);
    const locked = t.lockMs !== null && view.stage === 'ACTIVE' && Date.now() - view.lastSeenAt >= t.lockMs;
    return ok(res, {
      user: {
        userId: user.userId,
        role: user.role,
        userType: legacyUserType(user.role),
        email: user.email,
        mobile: user.mobile,
        firstName: user.firstName,
        lastName: user.lastName,
        patientId: user.patient?.id ?? null,
        doctorId: user.doctor?.id ?? null,
        /** The independent practice this doctor owns and administers (decision 2026-10-06). */
        ownedPracticeId: user.doctor?.ownedPractice?.id ?? null,
        /** Prescribing follows the registered profession (§3.7); psychologists, dietitians … do not. */
        canPrescribe: isPrescriber(user.doctor?.professionType),
        /** The doctor's workspace (§7.0.1): /doctor screens render this workspace only. */
        workspace: ws?.workspace ?? null,
        /** Credentials verified by the hospital (or the platform for an independent practice). */
        clinicianVerified: user.doctor ? user.doctor.status === 'approved' : null,
      },
      session: {
        stage: view.stage,
        locked,
        activeHospitalId: view.activeHospitalId,
        absoluteExpiresAt: new Date(view.absoluteExpiresAt).toISOString(),
        idleTimeoutMs: t.idleMs,
        lockAfterMs: t.lockMs,
        stepUpValidUntil: view.stepUpAt ? new Date(view.stepUpAt + stepUpMs()).toISOString() : null,
      },
      hospitals: memberships.map((m) => ({
        id: m.hospitalId,
        name: m.hospital.name,
        status: m.hospital.status,
        role: m.role,
      })),
      mfa: { enrolled, mandatory: mfaMandatory(user.role) },
      needsSessionPin: !isPatient(user.role) && !user.sessionPinHash,
      csrfToken: csrfFor(view.tokenHash),
    });
  },
);

const ActiveHospitalBody = z.strictObject({ hospitalId: z.string().min(1).max(64) });

authRouter.post(
  '/active-hospital',
  sessionGuarded({ summary: 'Choose the hospital this session acts for', body: ActiveHospitalBody }),
  auth(),
  async (req, res) => {
    const body = parse(ActiveHospitalBody, req, res);
    if (!body) return;
    const actor = actorOf(req);
    const m = await db.hospitalMembership.findFirst({
      where: { userId: actor.userId, hospitalId: body.hospitalId, status: 'ACTIVE' },
      select: { id: true },
    });
    if (!m) return fail(res, 404, 'NOT_FOUND', 'Hospital not found');
    const { token, session } = await rotateSession(db, actor.session, { activeHospitalId: body.hospitalId });
    startSession(res, token, session);
    return ok(res, { activeHospitalId: body.hospitalId });
  },
);

// ── step-up, idle lock, session PIN ──────────────────────────────────────────

const StepUpBody = z.strictObject({
  secret: z.string().min(1).max(128),
  code: Code.optional(),
  recoveryCode: z.string().trim().min(10).max(20).optional(),
});

authRouter.post(
  '/step-up',
  sessionGuarded({ summary: 'Re-authenticate for sensitive actions', body: StepUpBody }),
  auth(),
  async (req, res) => {
    const body = parse(StepUpBody, req, res);
    if (!body) return;
    const view = actorOf(req).session;
    if (!(await attemptAllowed('stepup', view.id, 5))) {
      await revokeSession(db, view, 'step_up_attempts');
      clearSessionCookies(res);
      return tooMany(res);
    }
    const user = await db.user.findUniqueOrThrow({
      where: { userId: view.userId },
      select: { pinHash: true, passwordHash: true, role: true },
    });
    const first = await verifySecret(body.secret, usesPassword(user.role) ? user.passwordHash : user.pinHash);
    if (!first.ok) return invalidCredentials(res);
    if (await hasConfirmedTotp(db, view.userId)) {
      const second = body.code ? { code: body.code } : body.recoveryCode ? { recoveryCode: body.recoveryCode } : null;
      if (!second) return fail(res, 401, 'MFA_REQUIRED', 'Enter the code from your authenticator app');
      if (!(await secondFactorOk(view.userId, second))) return fail(res, 401, 'INVALID_CODE', 'That code is not valid');
    }
    const { token, session } = await rotateSession(db, view, { stepUp: true });
    startSession(res, token, session);
    return ok(res, { stepUpValidUntil: new Date((session.stepUpAt ?? Date.now()) + stepUpMs()).toISOString() });
  },
);

const UnlockBody = z.strictObject({ secret: z.string().min(1).max(128) });

authRouter.post(
  '/unlock',
  sessionGuarded({ summary: 'Unlock an idle-locked session', body: UnlockBody }),
  auth({ allowLocked: true }),
  async (req, res) => {
    const body = parse(UnlockBody, req, res);
    if (!body) return;
    const view = actorOf(req).session;
    const user = await db.user.findUniqueOrThrow({
      where: { userId: view.userId },
      select: { sessionPinHash: true, passwordHash: true },
    });
    // The session PIN is the fast path; without one the password unlocks.
    const result = await verifySecret(body.secret, user.sessionPinHash ?? user.passwordHash);
    if (!result.ok) {
      if (!(await attemptAllowed('unlock', view.id, 4))) {
        await revokeSession(db, view, 'unlock_attempts');
        clearSessionCookies(res);
        return fail(res, 401, 'SESSION_EXPIRED', 'Too many attempts — please sign in again');
      }
      return invalidCredentials(res);
    }
    await unlockSession(db, view);
    return ok(res, { unlocked: true });
  },
);

const SessionPinBody = z.strictObject({ pin: z.string() });

authRouter.post(
  '/session-pin',
  sessionGuarded({ summary: 'Set the quick-unlock PIN', body: SessionPinBody }),
  auth(),
  async (req, res) => {
    const body = parse(SessionPinBody, req, res);
    if (!body) return;
    const actor = actorOf(req);
    if (isPatient(actor.role)) return fail(res, 403, 'FORBIDDEN', 'Session PINs are for staff workstations');
    const problem = pinProblem(body.pin);
    if (problem) return fail(res, 400, 'WEAK_PIN', problem);
    const user = await db.user.findUniqueOrThrow({ where: { userId: actor.userId }, select: { sessionPinHash: true } });
    // Setting the first PIN is part of onboarding; changing it needs a step-up.
    if (user.sessionPinHash && !hasRecentStepUp(actor.session)) {
      return fail(res, 403, 'STEP_UP_REQUIRED', 'Confirm your identity to continue');
    }
    await db.user.update({ where: { userId: actor.userId }, data: { sessionPinHash: await hashSecret(body.pin) } });
    return ok(res, { sessionPinSet: true });
  },
);

// Change your own password (staff) or PIN (patients). The step-up already
// proved the current secret (+ TOTP); every other session is signed out.
const SecretChangeBody = z.strictObject({ secret: z.string().max(128) });

authRouter.post(
  '/secret/change',
  sessionGuarded({ summary: 'Change the PIN or password (fresh step-up)', body: SecretChangeBody }),
  auth(),
  requireStepUp,
  async (req, res) => {
    const body = parse(SecretChangeBody, req, res);
    if (!body) return;
    const actor = actorOf(req);
    const user = await db.user.findUniqueOrThrow({ where: { userId: actor.userId }, select: { email: true } });
    const staff = usesPassword(actor.role);
    const problem = staff ? passwordProblem(body.secret, user.email) : pinProblem(body.secret);
    if (problem) return fail(res, 400, staff ? 'WEAK_PASSWORD' : 'WEAK_PIN', problem);
    const hash = await hashSecret(body.secret);
    await db.user.update({
      where: { userId: actor.userId },
      data: staff
        ? { passwordHash: hash, passwordChangedAt: new Date() }
        : { pinHash: hash, pinLength: '6', mustResetPin: false },
    });
    const revoked = await revokeAllForUser(
      db,
      actor.userId,
      staff ? 'password_changed' : 'pin_changed',
      actor.sessionId,
    );
    await sendNotice(
      db,
      actor.userId,
      staff ? 'password changed' : 'PIN changed',
      `Your MediVault ${staff ? 'password' : 'PIN'} was changed. If this was not you, contact support immediately.`,
    );
    return ok(res, { changed: true, otherSessionsSignedOut: revoked });
  },
);

// ── sessions ─────────────────────────────────────────────────────────────────

authRouter.get('/sessions', sessionGuarded({ summary: 'My signed-in sessions' }), auth(), async (req, res) => {
  const actor = actorOf(req);
  const rows = await listSessions(db, actor.userId);
  return ok(
    res,
    rows.map((s) => ({
      id: s.id,
      current: s.id === actor.sessionId,
      createdAt: s.createdAt,
      lastSeenAt: s.lastSeenAt,
      ip: s.ip,
      device: s.device?.label ?? null,
    })),
  );
});

authRouter.post(
  '/sessions/revoke-others',
  sessionGuarded({ summary: 'Sign out all my other sessions' }),
  auth(),
  async (req, res) => {
    const actor = actorOf(req);
    const count = await revokeAllForUser(db, actor.userId, 'revoked_by_user', actor.sessionId);
    return ok(res, { revoked: count });
  },
);

authRouter.delete(
  '/sessions/:id',
  sessionGuarded({ summary: 'Sign out one of my sessions', params: SessionIdParams }),
  auth(),
  async (req, res) => {
    const actor = actorOf(req);
    const row = await db.authSession.findFirst({
      where: { id: String(req.params.id), userId: actor.userId, revokedAt: null },
      select: { id: true, tokenHash: true },
    });
    if (!row) return fail(res, 404, 'NOT_FOUND', 'Session not found');
    await revokeSession(db, row, 'revoked_by_user');
    if (row.id === actor.sessionId) clearSessionCookies(res);
    return ok(res, { revoked: 1 });
  },
);

// ── MFA management ───────────────────────────────────────────────────────────

authRouter.post(
  '/mfa/totp/enroll',
  sessionGuarded({ summary: 'Start authenticator enrolment' }),
  auth({ stages: ['ACTIVE', 'MFA_PENDING'] }),
  async (req, res) => {
    const actor = actorOf(req);
    const enrolled = await hasConfirmedTotp(db, actor.userId);
    if (enrolled) {
      if (actor.session.stage !== 'ACTIVE')
        return fail(res, 409, 'MFA_ALREADY_ENROLLED', 'Use your authenticator app to sign in');
      if (!hasRecentStepUp(actor.session))
        return fail(res, 403, 'STEP_UP_REQUIRED', 'Confirm your identity to continue');
    }
    const user = await db.user.findUniqueOrThrow({
      where: { userId: actor.userId },
      select: { email: true, userId: true },
    });
    const { secret, otpauthUri } = await beginTotpEnrolment(db, actor.userId, user.email ?? user.userId);
    return ok(res, { secret, otpauthUri });
  },
);

const ConfirmBody = z.strictObject({ code: Code });

authRouter.post(
  '/mfa/totp/confirm',
  sessionGuarded({ summary: 'Confirm authenticator enrolment', body: ConfirmBody }),
  auth({ stages: ['ACTIVE', 'MFA_PENDING'] }),
  async (req, res) => {
    const body = parse(ConfirmBody, req, res);
    if (!body) return;
    const view = actorOf(req).session;
    if (!(await attemptAllowed('mfa-confirm', view.id, 10))) return tooMany(res);
    if (!(await verifyTotp(db, view.userId, body.code, true)))
      return fail(res, 401, 'INVALID_CODE', 'That code is not valid — check the time on your phone');
    const recoveryCodes = await issueRecoveryCodes(db, view.userId);
    const { token, session } = await rotateSession(db, view, { stage: 'ACTIVE', mfaVerified: true, stepUp: true });
    startSession(res, token, session);
    await sendNotice(
      db,
      view.userId,
      'authenticator app added',
      'An authenticator app was added to your account. If this was not you, contact your administrator immediately.',
    );
    return ok(res, { recoveryCodes, next: 'DONE' });
  },
);

authRouter.post(
  '/mfa/recovery-codes',
  sessionGuarded({ summary: 'Issue new recovery codes (fresh step-up)' }),
  auth(),
  requireStepUp,
  async (req, res) => {
    const actor = actorOf(req);
    if (!(await hasConfirmedTotp(db, actor.userId)))
      return fail(res, 409, 'MFA_NOT_ENROLLED', 'Set up an authenticator app first');
    return ok(res, { recoveryCodes: await issueRecoveryCodes(db, actor.userId) });
  },
);

authRouter.delete(
  '/mfa',
  sessionGuarded({ summary: 'Turn off two-factor authentication where the role allows it' }),
  auth(),
  requireStepUp,
  async (req, res) => {
    const actor = actorOf(req);
    if (mfaMandatory(actor.role))
      return fail(res, 403, 'MFA_MANDATORY', 'Two-factor authentication is required for your role');
    await disableMfa(db, actor.userId);
    return ok(res, { disabled: true });
  },
);

// Administrative account actions (step-up; scope checked against the DB).
authRouter.post(
  '/users/:userId/mfa-reset',
  sessionGuarded({ summary: 'Reset a user’s second factor (administrators, fresh step-up)', params: UserIdParams }),
  auth(),
  requireStepUp,
  async (req, res) => {
    const actor = actorOf(req);
    const target = String(req.params.userId);
    if (!(await mayManageUser(db, actor, target))) return fail(res, 404, 'NOT_FOUND', 'User not found');
    await disableMfa(db, target);
    await revokeAllForUser(db, target, 'mfa_reset');
    logger.info(`MFA reset for user ${target} by ${actor.userId}`);
    return ok(res, { reset: true });
  },
);

authRouter.post(
  '/users/:userId/sessions/revoke',
  sessionGuarded({ summary: 'Sign a user out everywhere (administrators, fresh step-up)', params: UserIdParams }),
  auth(),
  requireStepUp,
  async (req, res) => {
    const actor = actorOf(req);
    const target = String(req.params.userId);
    if (!(await mayManageUser(db, actor, target))) return fail(res, 404, 'NOT_FOUND', 'User not found');
    return ok(res, { revoked: await revokeAllForUser(db, target, 'revoked_by_admin') });
  },
);

// ── second contact (verify the phone if you registered by email, or vice versa) ─

const ContactBody = z.strictObject({ contactValue: z.string().trim().min(5).max(254) });

authRouter.post(
  '/contact/initiate',
  sessionGuarded({ summary: 'Add a second contact: send a code', body: ContactBody }),
  auth(),
  async (req, res) => {
    const body = parse(ContactBody, req, res);
    if (!body) return;
    const actor = actorOf(req);
    const id = normaliseIdentifier(body.contactValue);
    if (!id || 'userId' in id)
      return fail(res, 400, 'VALIDATION_FAILED', 'Enter a valid email address or mobile number');
    const contact = 'email' in id ? id.email : id.mobile;
    if (!(await attemptAllowed('contact', actor.userId, 10))) return tooMany(res);
    const taken = await db.user.findFirst({
      where: {
        userId: { not: actor.userId },
        ...('email' in id ? { email: { equals: contact, mode: 'insensitive' as const } } : { mobile: contact }),
      },
      select: { userId: true },
    });
    if (taken) return fail(res, 409, 'CONTACT_IN_USE', 'This contact is already used by another account');
    const otp = await issueOtp(db, 'secondary_verification', contact, actor.userId);
    if (!otp) return tooMany(res);
    await deliverOtp(contact, otp.code, 'registration');
    return ok(res, { otpHandle: otp.handle, sentTo: maskContact(contact) });
  },
);

authRouter.post(
  '/contact/verify',
  sessionGuarded({ summary: 'Add a second contact: verify the code', body: OtpBody }),
  auth(),
  async (req, res) => {
    const body = parse(OtpBody, req, res);
    if (!body) return;
    const actor = actorOf(req);
    const result = await consumeOtp(db, 'secondary_verification', body.otpHandle, body.code);
    if (!result.ok || result.userId !== actor.userId) {
      if (!result.ok && result.reason === 'locked') return tooMany(res);
      return fail(res, 401, 'INVALID_CODE', 'That code is not valid');
    }
    const isEmail = result.identifier.includes('@');
    try {
      await db.user.update({
        where: { userId: actor.userId },
        data: isEmail
          ? { email: result.identifier, isEmailVerified: true }
          : { mobile: result.identifier, isMobileVerified: true },
      });
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002')
        return fail(res, 409, 'CONTACT_IN_USE', 'This contact is already used by another account');
      throw err;
    }
    return ok(res, { verified: isEmail ? 'email' : 'mobile' });
  },
);

// ── patient registration ─────────────────────────────────────────────────────

const InitiateBody = z.strictObject({
  contactMethod: z.enum(['email', 'mobile']),
  contactValue: z.string().trim().min(5).max(254),
});

authRouter.post(
  '/register/initiate',
  signInFlow({ summary: 'Patient registration: send a code', body: InitiateBody }),
  async (req, res) => {
    const body = parse(InitiateBody, req, res);
    if (!body) return;
    const id = normaliseIdentifier(body.contactValue);
    if (!id || (body.contactMethod === 'email' ? !('email' in id) : !('mobile' in id))) {
      return fail(
        res,
        400,
        'VALIDATION_FAILED',
        body.contactMethod === 'email' ? 'Enter a valid email address' : 'Enter a valid mobile number',
      );
    }
    if (!(await attemptAllowed('register-ip', clientIp(req), 20))) return tooMany(res);
    const contact = 'email' in id ? id.email : (id as { mobile: string }).mobile;
    // Whether the contact is already registered is only revealed after the OTP
    // proves the caller controls it.
    const otp = await issueOtp(db, 'registration', contact, null);
    if (!otp) return tooMany(res);
    await deliverOtp(contact, otp.code, 'registration');
    return ok(res, { otpHandle: otp.handle, sentTo: maskContact(contact), expiresInSeconds: 300 });
  },
);

const VerifyBody = z.strictObject({ otpHandle: Handle, code: Code });

async function verifyToTicket(type: OtpType, req: Request, res: Response) {
  const body = parse(VerifyBody, req, res);
  if (!body) return;
  const result = await consumeOtp(db, type, body.otpHandle, body.code);
  if (!result.ok) {
    if (result.reason === 'locked') return tooMany(res);
    return fail(res, 401, result.reason === 'expired' ? 'CODE_EXPIRED' : 'INVALID_CODE', 'That code is not valid');
  }
  return ok(res, { ticket: ticketFor(body.otpHandle) });
}

authRouter.post(
  '/register/verify',
  signInFlow({ summary: 'Patient registration: verify the code', body: VerifyBody }),
  (req, res) => verifyToTicket('registration', req, res),
);

const CompleteBody = z.strictObject({ ticket: Ticket, pin: z.string(), firstName: Name, lastName: Name.optional() });

const newUserId = () => `MV-IND-${randomInt(0, 0xffffff).toString(16).toUpperCase().padStart(6, '0')}`;

authRouter.post(
  '/register/complete',
  signInFlow({ summary: 'Patient registration: set the PIN and name', body: CompleteBody }),
  async (req, res) => {
    const body = parse(CompleteBody, req, res);
    if (!body) return;
    const problem = pinProblem(body.pin);
    if (problem) return fail(res, 400, 'WEAK_PIN', problem);
    const pinHash = await hashSecret(body.pin);
    let user;
    try {
      user = await db.$transaction(async (tx) => {
        const otp = await redeemTicket(tx, 'registration', body.ticket);
        if (!otp) return null;
        const isEmail = otp.identifier.includes('@');
        return tx.user.create({
          data: {
            userId: newUserId(),
            role: 'patient',
            pinHash,
            pinLength: '6',
            firstName: body.firstName,
            lastName: body.lastName ?? null,
            ...(isEmail
              ? { email: otp.identifier, isEmailVerified: true }
              : { mobile: otp.identifier, isMobileVerified: true }),
          },
          select: { userId: true, role: true },
        });
      });
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002')
        return fail(res, 409, 'ACCOUNT_EXISTS', 'An account already uses this contact — sign in or reset your PIN');
      throw err;
    }
    if (!user) return fail(res, 401, 'TICKET_INVALID', 'Verification expired — start again');
    const device = await deviceFor(req, res, user.userId);
    await db.userDevice.update({ where: { id: device.id }, data: { verifiedAt: new Date() } });
    const { token, session } = await createSession(db, {
      userId: user.userId,
      role: user.role,
      stage: 'ACTIVE',
      stepUp: true,
      ip: clientIp(req),
      userAgent: userAgent(req),
      deviceId: device.id,
    });
    startSession(res, token, session);
    return ok(res, { userId: user.userId, next: 'DONE' }, 201);
  },
);

// ── PIN reset (patients) and password reset (staff) ──────────────────────────

const ResetInitiateBody = z.strictObject({ identifier: Identifier });

/** Always answers the same way so the response never reveals whether an account exists. */
function resetInitiate(type: 'forgot_pin' | 'password_reset') {
  return async (req: Request, res: Response) => {
    const body = parse(ResetInitiateBody, req, res);
    if (!body) return;
    if (!(await attemptAllowed(`${type}-id`, body.identifier.toLowerCase(), 5))) return tooMany(res);
    if (!(await attemptAllowed(`${type}-ip`, clientIp(req), 20))) return tooMany(res);
    const user = await findUser(body.identifier);
    const eligible =
      user &&
      user.isActive &&
      !user.isBlocked &&
      (type === 'forgot_pin' ? isPatient(user.role) : !isPatient(user.role));
    // Staff resets go to the email address only (staff accounts are email-bound).
    const contact = !eligible ? null : type === 'password_reset' ? user.email : (user.mobile ?? user.email);
    let handle = `${type}_${randomInt(1e9, 1e10)}${Date.now().toString(36)}`;
    if (user && contact) {
      const otp = await issueOtp(db, type, contact, user.userId);
      if (otp) {
        // The answer must not reveal whether the account exists, so a failed send is
        // logged rather than reported; the person can ask for a new code.
        await deliverOtp(contact, otp.code, type).catch((err: { code?: string }) =>
          logger.warn(`reset code not delivered: ${err.code}`),
        );
        handle = otp.handle;
      }
    }
    return ok(res, {
      otpHandle: handle,
      message: 'If an account matches, a code has been sent to its registered contact.',
    });
  };
}

authRouter.post(
  '/pin-reset/initiate',
  signInFlow({ summary: 'PIN reset: send a code', body: ResetInitiateBody }),
  resetInitiate('forgot_pin'),
);
authRouter.post(
  '/pin-reset/verify',
  signInFlow({ summary: 'PIN reset: verify the code', body: VerifyBody }),
  (req, res) => verifyToTicket('forgot_pin', req, res),
);
authRouter.post(
  '/password-reset/initiate',
  signInFlow({ summary: 'Password reset: send a code', body: ResetInitiateBody }),
  resetInitiate('password_reset'),
);
authRouter.post(
  '/password-reset/verify',
  signInFlow({ summary: 'Password reset: verify the code', body: VerifyBody }),
  (req, res) => verifyToTicket('password_reset', req, res),
);

const PinResetBody = z.strictObject({ ticket: Ticket, pin: z.string() });

authRouter.post(
  '/pin-reset/complete',
  signInFlow({ summary: 'PIN reset: set the new PIN', body: PinResetBody }),
  async (req, res) => {
    const body = parse(PinResetBody, req, res);
    if (!body) return;
    const problem = pinProblem(body.pin);
    if (problem) return fail(res, 400, 'WEAK_PIN', problem);
    const pinHash = await hashSecret(body.pin);
    const userId = await db.$transaction(async (tx) => {
      const otp = await redeemTicket(tx, 'forgot_pin', body.ticket);
      if (!otp?.userId) return null;
      await tx.user.update({
        where: { userId: otp.userId },
        data: { pinHash, pinLength: '6', mustResetPin: false, failedLoginAttempts: 0, lockedUntil: null },
      });
      return otp.userId;
    });
    if (!userId) return fail(res, 401, 'TICKET_INVALID', 'Verification expired — start again');
    await revokeAllForUser(db, userId, 'pin_reset');
    // The OTP proved control of the contact from this browser: trust the device.
    const device = await deviceFor(req, res, userId);
    await db.userDevice.update({ where: { id: device.id }, data: { verifiedAt: new Date(), revokedAt: null } });
    await sendNotice(
      db,
      userId,
      'PIN changed',
      'Your MediVault PIN was changed. If this was not you, reset it now and contact support.',
    );
    return ok(res, { next: 'SIGN_IN' });
  },
);

const PasswordResetBody = z.strictObject({ ticket: Ticket, password: z.string() });

authRouter.post(
  '/password-reset/complete',
  signInFlow({ summary: 'Password reset: set the new password', body: PasswordResetBody }),
  async (req, res) => {
    const body = parse(PasswordResetBody, req, res);
    if (!body) return;
    if (typeof body.password !== 'string' || body.password.length > 128)
      return fail(res, 400, 'WEAK_PASSWORD', 'Password must be at most 128 characters');
    const passwordHash = await hashSecret(body.password);
    const result = await db
      .$transaction(async (tx) => {
        const otp = await redeemTicket(tx, 'password_reset', body.ticket);
        if (!otp?.userId) return { error: 'ticket' as const };
        const user = await tx.user.findUniqueOrThrow({ where: { userId: otp.userId }, select: { email: true } });
        const problem = passwordProblem(body.password, user.email);
        if (problem) throw Object.assign(new Error(problem), { weak: true });
        await tx.user.update({
          where: { userId: otp.userId },
          data: { passwordHash, passwordChangedAt: new Date(), failedLoginAttempts: 0, lockedUntil: null },
        });
        return { userId: otp.userId, email: user.email };
      })
      .catch((err: Error & { weak?: boolean }) => {
        if (err.weak) return { error: 'weak' as const, message: err.message };
        throw err;
      });
    if ('error' in result) {
      return result.error === 'weak'
        ? fail(res, 400, 'WEAK_PASSWORD', result.message ?? 'Choose a stronger password')
        : fail(res, 401, 'TICKET_INVALID', 'Verification expired — start again');
    }
    await revokeAllForUser(db, result.userId, 'password_reset');
    await sendNotice(
      db,
      result.userId,
      'password changed',
      'Your MediVault password was changed. If this was not you, contact your administrator immediately.',
    );
    return ok(res, { next: 'SIGN_IN' });
  },
);

/** Re-exported for the invites module, which starts a session after acceptance. */
export async function startInvitedSession(
  req: Request,
  res: Response,
  user: { userId: string; role: Role },
  activeHospitalId: string | null,
) {
  const device = await deviceFor(req, res, user.userId);
  const stage = mfaMandatory(user.role) ? 'MFA_PENDING' : 'ACTIVE';
  const { token, session } = await createSession(db, {
    userId: user.userId,
    role: user.role,
    stage,
    stepUp: stage === 'ACTIVE',
    activeHospitalId,
    ip: clientIp(req),
    userAgent: userAgent(req),
    deviceId: device.id,
  });
  startSession(res, token, session);
  return stage === 'ACTIVE' ? 'DONE' : 'MFA_ENROLLMENT_REQUIRED';
}
