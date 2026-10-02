// One-time codes for registration, new-device sign-in, PIN reset and password
// reset (brief §3.3): 6 digits, 5-minute TTL, 5 attempts, keyed hash at rest.
// The code itself is only ever handed to the delivery channel — never logged.
import { randomInt, timingSafeEqual } from 'node:crypto';
import type { OtpType, Prisma, PrismaClient } from '@prisma/client';
import { keyedHash } from '../crypto/secretbox.ts';

export const OTP_TTL_MS = 5 * 60_000;
export const OTP_MAX_ATTEMPTS = 5;
/** Codes one identifier may be sent per hour (AUTH_OTP_MAX_PER_HOUR, default 5). */
const maxIssuedPerHour = () => Number(process.env.AUTH_OTP_MAX_PER_HOUR) || 5;

const codeHash = (handle: string, code: string) => keyedHash('otp-v1', `${handle}:${code}`);

export interface IssuedOtp {
  handle: string;
  code: string;
}

/** Creates an OTP record; returns null when the identifier exceeded its hourly quota. */
export async function issueOtp(
  db: PrismaClient,
  type: OtpType,
  identifier: string,
  userId: string | null,
): Promise<IssuedOtp | null> {
  const recent = await db.otpLog.count({ where: { identifier, createdAt: { gte: new Date(Date.now() - 3_600_000) } } });
  if (recent >= maxIssuedPerHour()) return null;
  const handle = `${type}_${randomInt(1e9, 1e10)}${Date.now().toString(36)}`;
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  await db.otpLog.create({
    data: {
      sessionId: handle,
      identifier,
      userId,
      type,
      otpHash: codeHash(handle, code),
      expiresAt: new Date(Date.now() + OTP_TTL_MS),
    },
  });
  return { handle, code };
}

export type OtpCheck =
  { ok: true; identifier: string; userId: string | null } | { ok: false; reason: 'invalid' | 'expired' | 'locked' };

/** Verifies and consumes an OTP. Every wrong attempt counts; the fifth locks the code. */
export async function consumeOtp(db: PrismaClient, type: OtpType, handle: unknown, code: unknown): Promise<OtpCheck> {
  if (typeof handle !== 'string' || typeof code !== 'string' || !/^\d{6}$/.test(code))
    return { ok: false, reason: 'invalid' };
  const row = await db.otpLog.findUnique({ where: { sessionId: handle } });
  if (!row || row.type !== type || row.isUsed) return { ok: false, reason: 'invalid' };
  if (row.expiresAt.getTime() < Date.now()) return { ok: false, reason: 'expired' };
  if (row.attempts >= OTP_MAX_ATTEMPTS) return { ok: false, reason: 'locked' };
  const expected = Buffer.from(row.otpHash, 'hex');
  const actual = Buffer.from(codeHash(handle, code), 'hex');
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    await db.otpLog.update({ where: { id: row.id }, data: { attempts: { increment: 1 } } });
    return { ok: false, reason: row.attempts + 1 >= OTP_MAX_ATTEMPTS ? 'locked' : 'invalid' };
  }
  // Conditional update: two concurrent correct submissions cannot both succeed.
  const used = await db.otpLog.updateMany({
    where: { id: row.id, isUsed: false },
    data: { isUsed: true, verifiedAt: new Date() },
  });
  if (used.count !== 1) return { ok: false, reason: 'invalid' };
  return { ok: true, identifier: row.identifier, userId: row.userId };
}

// A verified OTP is exchanged for a ticket that authorises exactly one follow-up
// step (create the account, set the new PIN / password) within 15 minutes.
const TICKET_TTL_MS = 15 * 60_000;

export const ticketFor = (handle: string) => `${handle}.${keyedHash('otp-ticket-v1', handle)}`;

/** Redeems a ticket inside the caller's transaction; returns the verified OTP row or null. */
export async function redeemTicket(tx: Prisma.TransactionClient, type: OtpType, ticket: unknown) {
  if (typeof ticket !== 'string' || ticket.length > 200) return null;
  const dot = ticket.lastIndexOf('.');
  const handle = ticket.slice(0, dot);
  const mac = Buffer.from(ticket.slice(dot + 1));
  const expected = Buffer.from(keyedHash('otp-ticket-v1', handle));
  if (dot <= 0 || mac.length !== expected.length || !timingSafeEqual(mac, expected)) return null;
  const claimed = await tx.otpLog.updateMany({
    where: {
      sessionId: handle,
      type,
      isUsed: true,
      redeemedAt: null,
      verifiedAt: { gte: new Date(Date.now() - TICKET_TTL_MS) },
    },
    data: { redeemedAt: new Date() },
  });
  if (claimed.count !== 1) return null;
  return tx.otpLog.findUnique({ where: { sessionId: handle }, select: { identifier: true, userId: true } });
}
