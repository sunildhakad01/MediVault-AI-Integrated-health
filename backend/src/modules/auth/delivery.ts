// Delivers one-time codes and account notices. Codes are written only into the
// message body handed to the provider — never logged (brief §2, B-11).
// Codes are sent synchronously through the time-boxed senders (the user is waiting
// for them); notices go through the outbox and are retried by the worker.
import type { Prisma, PrismaClient } from '@prisma/client';
import { logger } from '../../platform/log/logger.ts';
import { AppError } from '../../platform/http/errors.ts';
import { sendEmailStrict, sendSmsStrict } from '../../platform/outbound/messaging.ts';
import { notifyUser } from '../../platform/outbox/outbox.ts';

const APP = process.env.APP_NAME || 'MediVault';

const PURPOSE: Record<string, string> = {
  registration: 'verify your contact details',
  new_device: 'confirm sign-in from a new device',
  forgot_pin: 'reset your PIN',
  password_reset: 'reset your password',
};

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Sends a one-time code; 503 DELIVERY_UNAVAILABLE when the provider fails or times out. */
export async function deliverOtp(contact: string, code: string, purpose: string): Promise<void> {
  const why = PURPOSE[purpose] ?? 'continue';
  try {
    if (contact.includes('@')) {
      await sendEmailStrict(
        contact,
        `${APP} — your verification code`,
        `<p>Your ${APP} code to ${why} is:</p><p style="font-size:28px;font-weight:bold;letter-spacing:6px">${code}</p>` +
          `<p>It is valid for 5 minutes and can be used once. If you did not request it, ignore this message.</p>`,
      );
    } else {
      await sendSmsStrict(contact, `${code} is your ${APP} code to ${why}. Valid 5 minutes. Do not share it.`);
    }
  } catch (err) {
    // The provider's message can echo the address: log the error class only.
    logger.warn(`one-time code not delivered (${purpose}): ${(err as Error).name}`);
    throw new AppError(503, 'DELIVERY_UNAVAILABLE', 'We could not send the code right now. Please try again shortly.');
  }
}

/** A security notice (in-app, plus e-mail when the account has one), delivered after commit. */
export async function sendNotice(
  db: PrismaClient | Prisma.TransactionClient,
  userId: string,
  subject: string,
  text: string,
): Promise<void> {
  await notifyUser(db, {
    userId,
    type: 'security',
    title: subject.charAt(0).toUpperCase() + subject.slice(1),
    message: text,
    email: { subject: `${APP} — ${subject}` },
  });
}

/** Subject and body of an invitation e-mail. */
export function inviteEmail(
  link: string,
  role: string,
  hospitalName: string | null,
): { subject: string; html: string } {
  const where = hospitalName ? ` at ${escape(hospitalName)}` : '';
  return {
    subject: `${APP} — you have been invited`,
    html:
      `<p>You have been invited to ${APP} as <strong>${escape(role.replace(/_/g, ' '))}</strong>${where}.</p>` +
      `<p><a href="${escape(link)}">Accept the invitation</a> (valid for 72 hours, single use).</p>` +
      `<p>If you were not expecting this, ignore this message.</p>`,
  };
}

export const maskContact = (contact: string) =>
  contact.includes('@') ? `${contact[0]}***@${contact.split('@')[1]}` : `******${contact.slice(-4)}`;
