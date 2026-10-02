// Session cookie, CSRF and the request guards every route uses (brief §3.3).
//   __Host-mv_sid   opaque session token — HttpOnly, Secure, SameSite=Lax, Path=/
//   __Host-mv_csrf  CSRF token bound to the session — readable by the page,
//                   echoed back in X-CSRF-Token on every unsafe request.
import { timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { PrismaClient, Role } from '@prisma/client';
import { keyedHash } from '../crypto/secretbox.ts';
import { legacyUserType } from './policy.ts';
import { hashToken, hasRecentStepUp, resolveSession, revokeSession, type SessionView } from './sessions.ts';

export const SESSION_COOKIE = '__Host-mv_sid';
export const CSRF_COOKIE = '__Host-mv_csrf';
const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export interface Actor {
  userId: string;
  role: Role;
  sessionId: string;
  activeHospitalId: string | null;
  session: SessionView;
}

declare module 'express-serve-static-core' {
  interface Request {
    actor?: Actor;
    /** TEMPORARY legacy shape read by pre-Phase-4 routes. */
    user?: { userId: string; userType: string; role: Role; email?: string | null };
  }
}

export function readCookie(req: Request, name: string): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === name) {
      try {
        return decodeURIComponent(part.slice(eq + 1).trim());
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

export const csrfFor = (tokenHash: string) => keyedHash('csrf-v1', tokenHash);

const base = { path: '/', secure: true, sameSite: 'lax' as const };

/** Sets both cookies; they expire with the session's absolute lifetime. */
export function setSessionCookies(res: Response, token: string, session: SessionView): string {
  const csrf = csrfFor(session.tokenHash);
  const maxAge = session.absoluteExpiresAt - Date.now();
  res.cookie(SESSION_COOKIE, token, { ...base, httpOnly: true, maxAge });
  res.cookie(CSRF_COOKIE, csrf, { ...base, httpOnly: false, maxAge });
  return csrf;
}

export function clearSessionCookies(res: Response): void {
  res.clearCookie(SESSION_COOKIE, { ...base, httpOnly: true });
  res.clearCookie(CSRF_COOKIE, { ...base, httpOnly: false });
}

const deny = (res: Response, status: number, code: string, message: string) =>
  res.status(status).json({ success: false, error: { code, message }, message });

function sameValue(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * Global guard: any unsafe request that carries a session cookie must carry the
 * matching X-CSRF-Token. Requests without a session (login, registration) must
 * be JSON, which forces a CORS preflight for cross-site callers.
 */
export function csrfGuard(req: Request, res: Response, next: NextFunction) {
  if (!UNSAFE.has(req.method)) return next();
  const token = readCookie(req, SESSION_COOKIE);
  if (!token) {
    const type = req.headers['content-type'] ?? '';
    if (
      req.headers['content-length'] &&
      req.headers['content-length'] !== '0' &&
      !type.startsWith('application/json') &&
      !type.startsWith('multipart/form-data')
    ) {
      return deny(res, 415, 'UNSUPPORTED_MEDIA_TYPE', 'Requests must be JSON');
    }
    return next();
  }
  const header = req.get('x-csrf-token');
  if (!header || !sameValue(header, csrfFor(hashToken(token)))) {
    return deny(res, 403, 'CSRF_FAILED', 'Missing or invalid CSRF token');
  }
  return next();
}

export interface AuthOptions {
  /** Allow a locked staff session through (unlock, logout, me). */
  allowLocked?: boolean;
  /** Allow a session that has not finished sign-in (OTP / MFA / setup steps). */
  stages?: readonly SessionView['stage'][];
}

/** Builds the `authenticate` middleware bound to a Prisma client. */
export function authenticator(db: PrismaClient) {
  return (opts: AuthOptions = {}) =>
    async function authenticate(req: Request, res: Response, next: NextFunction) {
      try {
        const token = readCookie(req, SESSION_COOKIE);
        const background = req.get('x-activity') === 'background';
        const result = await resolveSession(db, token, !background);
        if (!result.ok) {
          if (token) clearSessionCookies(res);
          const expired = result.reason === 'idle' || result.reason === 'absolute';
          return deny(
            res,
            401,
            expired ? 'SESSION_EXPIRED' : 'UNAUTHENTICATED',
            expired ? 'Your session has expired' : 'Sign in required',
          );
        }
        const { session, locked } = result;
        const stages = opts.stages ?? ['ACTIVE'];
        if (!stages.includes(session.stage)) return deny(res, 401, 'SIGN_IN_INCOMPLETE', 'Finish signing in first');
        if (locked && !opts.allowLocked)
          return deny(res, 423, 'SESSION_LOCKED', 'Session locked — enter your session PIN');
        const user = await db.user.findUnique({
          where: { userId: session.userId },
          select: { email: true, isActive: true, isBlocked: true, deletedAt: true },
        });
        if (!user || !user.isActive || user.isBlocked || user.deletedAt) {
          await revokeSession(db, session, 'account_disabled');
          clearSessionCookies(res);
          return deny(res, 401, 'UNAUTHENTICATED', 'Sign in required');
        }
        req.actor = {
          userId: session.userId,
          role: session.role,
          sessionId: session.id,
          activeHospitalId: session.activeHospitalId,
          session,
        };
        req.user = {
          userId: session.userId,
          userType: legacyUserType(session.role),
          role: session.role,
          email: user.email,
        };
        return next();
      } catch (err) {
        return next(err);
      }
    };
}

/** The authenticated actor; only valid behind `authenticate`. */
export function actorOf(req: Request): Actor {
  if (!req.actor) throw new Error('route is not behind authenticate()');
  return req.actor;
}

/** Role gate on the fine-grained role. */
export const requireRole =
  (...roles: Role[]) =>
  (req: Request, res: Response, next: NextFunction) => {
    if (!req.actor) return deny(res, 401, 'UNAUTHENTICATED', 'Sign in required');
    if (!roles.includes(req.actor.role)) return deny(res, 403, 'FORBIDDEN', 'Insufficient permissions');
    return next();
  };

/** Sensitive actions need a fresh re-authentication (step-up within 5 minutes). */
export function requireStepUp(req: Request, res: Response, next: NextFunction) {
  if (!req.actor) return deny(res, 401, 'UNAUTHENTICATED', 'Sign in required');
  if (!hasRecentStepUp(req.actor.session))
    return deny(res, 403, 'STEP_UP_REQUIRED', 'Confirm your identity to continue');
  return next();
}
