// Delivers one-time codes and account notices. Codes are written only into the
// message body handed to the provider — never logged (brief §2, B-11).
import notifications from '../../services/notification.service.js';

const APP = process.env.APP_NAME || 'MediVault';

const PURPOSE: Record<string, string> = {
  registration: 'verify your contact details',
  new_device: 'confirm sign-in from a new device',
  forgot_pin: 'reset your PIN',
  password_reset: 'reset your password',
};

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export async function deliverOtp(contact: string, code: string, purpose: string): Promise<void> {
  const why = PURPOSE[purpose] ?? 'continue';
  if (contact.includes('@')) {
    await notifications.sendEmail(
      contact,
      `${APP} — your verification code`,
      `<p>Your ${APP} code to ${why} is:</p><p style="font-size:28px;font-weight:bold;letter-spacing:6px">${code}</p>` +
        `<p>It is valid for 5 minutes and can be used once. If you did not request it, ignore this message.</p>`,
    );
  } else {
    await notifications.sendSMS(contact, `${code} is your ${APP} code to ${why}. Valid 5 minutes. Do not share it.`);
  }
}

export async function sendNotice(email: string | null, subject: string, text: string): Promise<void> {
  if (!email) return;
  await notifications.sendEmail(email, `${APP} — ${subject}`, `<p>${escape(text)}</p>`);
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

export async function sendInviteEmail(
  email: string,
  link: string,
  role: string,
  hospitalName: string | null,
): Promise<void> {
  const { subject, html } = inviteEmail(link, role, hospitalName);
  await notifications.sendEmail(email, subject, html);
}

export const maskContact = (contact: string) =>
  contact.includes('@') ? `${contact[0]}***@${contact.split('@')[1]}` : `******${contact.slice(-4)}`;
