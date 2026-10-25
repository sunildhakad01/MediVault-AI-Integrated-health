const prisma = require('../config/prisma');
const { logger } = require('../platform/log/logger.ts');

// Reminders are outbox rows (delivered by outbox.drain): the SMS goes to the user's
// verified contact, resolved at delivery from User.id (B-50). Each row carries a dedupe
// key, so a tick that runs twice (another worker, a retry) sends nothing twice.
// Errors propagate: the job queue retries and, after the last attempt, dead-letters.
const { notifyUser } = require('../platform/outbox/outbox.ts');

/** Clinic-local date and minute (IST, no daylight saving) of an instant. */
const istParts = (at) => {
  const ist = new Date(at.getTime() + 5.5 * 60 * 60_000);
  const iso = ist.toISOString();
  return { date: iso.slice(0, 10), time: iso.slice(11, 16) };
};

/** Queues the reminders due in the IST minute of `at` (the job's scheduled time). Logs counts only — medicines are PHI. */
const fireReminders = async (at = new Date()) => {
  const { date, time } = istParts(at);
  const reminders = await prisma.medicationReminder.findMany({
    where: { active: true, deletedAt: null, reminderTimes: { has: time } },
  });
  let queued = 0;
  for (const rem of reminders) {
    const message = `MediVault Reminder: Time to take ${rem.medicineName} (${rem.frequency})${rem.note ? ` – ${rem.note}` : ''}. Stay healthy!`;
    const written = await notifyUser(
      prisma,
      {
        userId: rem.patientUserId,
        type: 'prescription',
        title: `Medicine Reminder: ${rem.medicineName}`,
        message,
        sms: true,
        metadata: { reminderId: rem.id, prescriptionId: rem.prescriptionId, reminderTime: time, reminderDate: date },
      },
      null,
      `reminder:${rem.id}:${date}T${time}`,
    );
    if (written) queued++;
  }
  if (queued) logger.info(`[Reminder] queued ${queued} reminder(s) for ${date} ${time} IST`);
  return queued;
};

/** One digest per patient per IST day. */
const fireDailyDigest = async (at = new Date()) => {
  const { date } = istParts(at);
  const reminders = await prisma.medicationReminder.findMany({ where: { active: true, deletedAt: null } });
  const byPatient = {};
  for (const rem of reminders) {
    if (!byPatient[rem.patientUserId]) byPatient[rem.patientUserId] = [];
    byPatient[rem.patientUserId].push(rem.medicineName);
  }
  let queued = 0;
  for (const [userId, medicines] of Object.entries(byPatient)) {
    const message = `Good morning! Today's medications: ${[...new Set(medicines)].join(', ')}. Take care and stay healthy!`;
    const written = await notifyUser(
      prisma,
      { userId, type: 'prescription', title: 'Daily Medication Reminder', message, metadata: { type: 'daily_digest' } },
      null,
      `digest:${userId}:${date}`,
    );
    if (written) queued++;
  }
  if (queued) logger.info(`[Reminder] queued ${queued} daily digest(s) for ${date}`);
  return queued;
};

// Scheduled by the worker (src/worker/jobs.ts) in the system context.
module.exports = { fireReminders, fireDailyDigest };
