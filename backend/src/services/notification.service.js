const nodemailer = require('nodemailer');
const prisma     = require('../config/prisma');
const logger     = require('../utils/logger.util');

const getTransporter = () => {
  if (process.env.EMAIL_HOST) {
    return nodemailer.createTransport({
      host:   process.env.EMAIL_HOST,
      port:   parseInt(process.env.EMAIL_PORT || '587'),
      secure: process.env.EMAIL_SECURE === 'true',
      auth:   { user: process.env.EMAIL_USER, pass: process.env.EMAIL_PASSWORD || process.env.EMAIL_PASS },
    });
  }
  return null;
};

// Provider selection: Twilio if TWILIO_* set, else MSG91 if MSG91_API_KEY set,
// else log-only fallback (dev). Both are pure REST calls — no SDK needed.
const sendSMS = async (phone, message) => {
  const axios = require('axios');
  try {
    if (process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_FROM_NUMBER) {
      const sid = process.env.TWILIO_ACCOUNT_SID;
      await axios.post(
        `https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`,
        new URLSearchParams({ To: phone, From: process.env.TWILIO_FROM_NUMBER, Body: message }),
        { auth: { username: sid, password: process.env.TWILIO_AUTH_TOKEN } }
      );
      logger.info(`SMS sent via Twilio to ${phone}`);
      return;
    }
    if (process.env.MSG91_API_KEY) {
      await axios.post('https://api.msg91.com/api/v5/flow/', {
        template_id: process.env.MSG91_TEMPLATE_ID || '',
        recipients: [{ mobiles: phone.replace('+', ''), message }],
      }, { headers: { authkey: process.env.MSG91_API_KEY, 'Content-Type': 'application/json' } });
      logger.info(`SMS sent via MSG91 to ${phone}`);
      return;
    }
    logger.info(`[SMS fallback] To: ${phone} | ${message}`);
  } catch (err) {
    logger.error(`SMS send failed to ${phone}: ${err.message}`);
  }
};

const sendEmail = async (to, subject, htmlBody) => {
  try {
    const transporter = getTransporter();
    if (!transporter) {
      logger.info(`[Email fallback] To: ${to} | Subject: ${subject}`);
      return;
    }
    await transporter.sendMail({
      from: process.env.EMAIL_FROM || '"MediVault" <noreply@medivault.in>',
      to, subject, html: htmlBody,
    });
    logger.info(`Email sent to ${to}`);
  } catch (err) {
    logger.error(`Email send failed to ${to}: ${err.message}`);
  }
};

const createNotification = async ({ userId, userType, type, title, message, metadata = {} }) => {
  try {
    await prisma.notification.create({ data: { userId, userType, type, title, message, metadata } });
  } catch (err) {
    logger.error(`Failed to create notification: ${err.message}`);
  }
};

const notify = async ({
  userId, userType, type, title, message, metadata = {},
  phone = null, email = null, emailSubject = null, emailBody = null,
  sendSmsFlag = false, sendEmailFlag = false,
}) => {
  await createNotification({ userId, userType, type, title, message, metadata });
  if (sendSmsFlag && phone)   await sendSMS(phone, message);
  if (sendEmailFlag && email) await sendEmail(email, emailSubject || title, emailBody || `<p>${message}</p>`);
};

module.exports = { notify, sendSMS, sendEmail, createNotification };
