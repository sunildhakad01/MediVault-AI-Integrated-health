// E-mail and SMS for the outbox (strict): every failure throws so the outbox
// retries with back-off; every call has a timeout and goes through the
// provider's circuit breaker. Without a provider, non-production builds send to
// the dev mail catcher (Mailpit); production refuses (a missing provider is an
// outage, not a silent success). Contact details and bodies are never logged.
import nodemailer, { type Transporter } from 'nodemailer';
import { callProvider } from './breaker.ts';

const EMAIL_TIMEOUT_MS = 15_000;
const SMS_TIMEOUT_MS = 10_000;

export class ProviderNotConfigured extends Error {}

let transporter: Transporter | null | undefined;
function mailer(): Transporter | null {
  if (transporter !== undefined) return transporter;
  transporter = process.env.EMAIL_HOST
    ? nodemailer.createTransport({
        host: process.env.EMAIL_HOST,
        port: Number(process.env.EMAIL_PORT || 587),
        secure: process.env.EMAIL_SECURE === 'true',
        connectionTimeout: EMAIL_TIMEOUT_MS,
        greetingTimeout: EMAIL_TIMEOUT_MS,
        socketTimeout: EMAIL_TIMEOUT_MS,
        ...(process.env.EMAIL_USER && { auth: { user: process.env.EMAIL_USER, pass: process.env.EMAIL_PASSWORD } }),
      })
    : null;
  return transporter;
}

export async function sendEmailStrict(to: string, subject: string, html: string): Promise<void> {
  const t = mailer();
  if (!t) throw new ProviderNotConfigured('no e-mail provider configured (EMAIL_HOST)');
  await callProvider('email', { timeoutMs: EMAIL_TIMEOUT_MS }, () =>
    t.sendMail({ from: process.env.EMAIL_FROM || '"MediVault" <noreply@medivault.in>', to, subject, html }),
  );
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export async function sendSmsStrict(phone: string, message: string): Promise<void> {
  if (process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_FROM_NUMBER) {
    const sid = process.env.TWILIO_ACCOUNT_SID;
    const auth = Buffer.from(`${sid}:${process.env.TWILIO_AUTH_TOKEN}`).toString('base64');
    await callProvider('sms.twilio', { timeoutMs: SMS_TIMEOUT_MS }, async (signal) => {
      const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, {
        method: 'POST',
        headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ To: phone, From: process.env.TWILIO_FROM_NUMBER as string, Body: message }),
        signal,
      });
      if (!res.ok) throw new Error(`Twilio answered ${res.status}`);
    });
    return;
  }
  if (process.env.MSG91_API_KEY) {
    await callProvider('sms.msg91', { timeoutMs: SMS_TIMEOUT_MS }, async (signal) => {
      const res = await fetch('https://api.msg91.com/api/v5/flow/', {
        method: 'POST',
        headers: { authkey: process.env.MSG91_API_KEY as string, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          template_id: process.env.MSG91_TEMPLATE_ID || '',
          recipients: [{ mobiles: phone.replace('+', ''), message }],
        }),
        signal,
      });
      if (!res.ok) throw new Error(`MSG91 answered ${res.status}`);
    });
    return;
  }
  if (process.env.NODE_ENV === 'production') throw new ProviderNotConfigured('no SMS provider configured');
  await sendEmailStrict(`${phone.replace(/\D/g, '')}@sms.mailpit.test`, 'SMS', `<pre>${escapeHtml(message)}</pre>`);
}
