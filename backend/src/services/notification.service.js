const nodemailer = require('nodemailer');
const prisma     = require('../config/prisma');
const logger     = require('../utils/logger.util');
const { outsideRequestTx } = require('../platform/db/requestTx.ts');

const getTransporter = () => {
  if (process.env.EMAIL_HOST) {
    return nodemailer.createTransport({
      host:   process.env.EMAIL_HOST,
      port:   parseInt(process.env.EMAIL_PORT || '587'),
      secure: process.env.EMAIL_SECURE === 'true',
      // Bounded like the outbox senders (platform/outbound/messaging.ts).
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 10_000,
      ...(process.env.EMAIL_USER && { auth: { user: process.env.EMAIL_USER, pass: process.env.EMAIL_PASSWORD } }),
    });
  }
  return null;
};

// Contact details are PHI: logs only ever see the last two digits / the domain.
const maskPhone = (phone) => `***${String(phone).slice(-2)}`;
const maskEmail = (email) => `***@${String(email).split('@')[1] || '?'}`;

// Provider selection: Twilio if TWILIO_* set, else MSG91 if MSG91_API_KEY set.
// Without a provider, non-production builds deliver the SMS body to the dev mail
// catcher (Mailpit) as <digits>@sms.mailpit.test; production fails loudly.
// Message bodies (which carry OTPs) are never logged.
const sendSMS = async (phone, message) => {
  const axios = require('axios');
  try {
    if (process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_FROM_NUMBER) {
      const sid = process.env.TWILIO_ACCOUNT_SID;
      await axios.post(
        `https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`,
        new URLSearchParams({ To: phone, From: process.env.TWILIO_FROM_NUMBER, Body: message }),
        { auth: { username: sid, password: process.env.TWILIO_AUTH_TOKEN }, timeout: 10000 }
      );
      logger.info(`SMS sent via Twilio to ${maskPhone(phone)}`);
      return;
    }
    if (process.env.MSG91_API_KEY) {
      await axios.post('https://api.msg91.com/api/v5/flow/', {
        template_id: process.env.MSG91_TEMPLATE_ID || '',
        recipients: [{ mobiles: phone.replace('+', ''), message }],
      }, { headers: { authkey: process.env.MSG91_API_KEY, 'Content-Type': 'application/json' }, timeout: 10000 });
      logger.info(`SMS sent via MSG91 to ${maskPhone(phone)}`);
      return;
    }
    if (process.env.NODE_ENV === 'production') {
      logger.error('SMS not sent: no SMS provider configured');
      return;
    }
    await sendEmail(`${String(phone).replace(/\D/g, '')}@sms.mailpit.test`, 'SMS', `<pre>${message}</pre>`);
  } catch (err) {
    logger.error(`SMS send failed to ${maskPhone(phone)}: ${err.message}`);
  }
};

const sendEmail = async (to, subject, htmlBody) => {
  try {
    const transporter = getTransporter();
    if (!transporter) {
      logger.warn(`Email not sent (no EMAIL_HOST configured) to ${maskEmail(to)}`);
      return;
    }
    await transporter.sendMail({
      from: process.env.EMAIL_FROM || '"MediVault" <noreply@medivault.in>',
      to, subject, html: htmlBody,
    });
    logger.info(`Email sent to ${maskEmail(to)}`);
  } catch (err) {
    logger.error(`Email send failed to ${maskEmail(to)}: ${err.message}`);
  }
};

// Notifications are side effects: they run outside the request transaction so a
// fire-and-forget call never hits a transaction that has already committed
// (Phase 5 moves them to an outbox written inside the transaction).
const createNotification = (args) => outsideRequestTx(() => createNotificationNow(args));

const createNotificationNow = async ({ userId, userType, type, title, message, metadata = {} }) => {
  try {
    await prisma.notification.create({ data: { userId, userType, type, title, message, metadata } });
  } catch (err) {
    logger.error(`Failed to create notification: ${err.message}`);
  }
};

const notify = (args) => outsideRequestTx(() => notifyNow(args));

const notifyNow = async ({
  userId, userType, type, title, message, metadata = {},
  phone = null, email = null, emailSubject = null, emailBody = null,
  sendSmsFlag = false, sendEmailFlag = false,
}) => {
  await createNotification({ userId, userType, type, title, message, metadata });
  if (sendSmsFlag && phone)   await sendSMS(phone, message);
  if (sendEmailFlag && email) await sendEmail(email, emailSubject || title, emailBody || `<p>${message}</p>`);
};

module.exports = { notify, sendSMS, sendEmail, createNotification };
