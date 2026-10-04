// TOTP second factor (RFC 6238, ±30 s, replay-protected) and single-use recovery
// codes (brief §3.3). TOTP secrets are encrypted under the KEK at rest.
import { randomBytes } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { generateSecret, generateURI, verifySync } from 'otplib';
import { open, seal } from '../crypto/secretbox.ts';
import { hashSecret, verifySecret } from './credentials.ts';

const ISSUER = 'MediVault';
const context = (userId: string) => `mfa-totp:${userId}`;

export async function hasConfirmedTotp(db: PrismaClient, userId: string): Promise<boolean> {
  return (
    (await db.mfaFactor.count({ where: { userId, type: 'TOTP', confirmedAt: { not: null }, disabledAt: null } })) > 0
  );
}

/** Starts (or restarts) enrolment: returns the secret once, for the authenticator app. */
export async function beginTotpEnrolment(db: PrismaClient, userId: string, label: string) {
  const secret = generateSecret();
  const { ciphertext, keyId } = seal(secret, context(userId));
  await db.$transaction([
    db.mfaFactor.updateMany({
      where: { userId, type: 'TOTP', confirmedAt: null, disabledAt: null },
      data: { disabledAt: new Date() },
    }),
    db.mfaFactor.create({ data: { userId, type: 'TOTP', secretCiphertext: new Uint8Array(ciphertext), keyId } }),
  ]);
  return { secret, otpauthUri: generateURI({ issuer: ISSUER, label, secret }) };
}

/** Verifies a code against the active (or, when `pending`, the enrolling) factor. */
export async function verifyTotp(db: PrismaClient, userId: string, code: unknown, pending = false): Promise<boolean> {
  if (typeof code !== 'string' || !/^\d{6}$/.test(code)) return false;
  const factor = await db.mfaFactor.findFirst({
    where: { userId, type: 'TOTP', disabledAt: null, confirmedAt: pending ? null : { not: null } },
    orderBy: { createdAt: 'desc' },
  });
  if (!factor) return false;
  const secret = open(factor.secretCiphertext, context(userId), factor.keyId).toString('utf8');
  const after = factor.lastUsedStep === null ? undefined : Number(factor.lastUsedStep);
  const result = verifySync({
    secret,
    token: code,
    epochTolerance: 30,
    ...(after !== undefined && { afterTimeStep: after }),
  });
  if (!result.valid || !('timeStep' in result) || typeof result.timeStep !== 'number') return false;
  // Conditional write so a code is accepted once even under concurrent requests.
  const step = BigInt(result.timeStep);
  const updated = await db.mfaFactor.updateMany({
    where: { id: factor.id, OR: [{ lastUsedStep: null }, { lastUsedStep: { lt: step } }] },
    data: { lastUsedStep: step, ...(pending && { confirmedAt: new Date() }) },
  });
  if (updated.count !== 1) return false;
  if (pending) {
    // A newly confirmed authenticator replaces any previous one.
    await db.mfaFactor.updateMany({
      where: { userId, type: 'TOTP', disabledAt: null, confirmedAt: { not: null }, id: { not: factor.id } },
      data: { disabledAt: new Date() },
    });
  }
  return true;
}

/** Replaces all recovery codes; returns the 10 plaintext codes exactly once. */
export async function issueRecoveryCodes(db: PrismaClient, userId: string): Promise<string[]> {
  const codes = Array.from({ length: 10 }, () =>
    randomBytes(5)
      .toString('hex')
      .toUpperCase()
      .replace(/(.{5})/, '$1-'),
  );
  const hashes = await Promise.all(codes.map((c) => hashSecret(c)));
  await db.$transaction([
    db.recoveryCode.updateMany({ where: { userId, usedAt: null }, data: { usedAt: new Date() } }),
    db.recoveryCode.createMany({ data: hashes.map((codeHash) => ({ userId, codeHash })) }),
  ]);
  return codes;
}

export async function consumeRecoveryCode(db: PrismaClient, userId: string, code: unknown): Promise<boolean> {
  if (typeof code !== 'string') return false;
  const normalised = code.trim().toUpperCase();
  const unused = await db.recoveryCode.findMany({ where: { userId, usedAt: null } });
  for (const rc of unused) {
    if ((await verifySecret(normalised, rc.codeHash)).ok) {
      const used = await db.recoveryCode.updateMany({
        where: { id: rc.id, usedAt: null },
        data: { usedAt: new Date() },
      });
      return used.count === 1;
    }
  }
  return false;
}

export async function disableMfa(db: PrismaClient, userId: string): Promise<void> {
  await db.$transaction([
    db.mfaFactor.updateMany({ where: { userId, disabledAt: null }, data: { disabledAt: new Date() } }),
    db.recoveryCode.updateMany({ where: { userId, usedAt: null }, data: { usedAt: new Date() } }),
  ]);
}
