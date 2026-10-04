const prisma = require('../config/prisma');
const logger = require('../utils/logger.util');

// Reminders are outbox rows (delivered by outbox.drain): the SMS goes to the
// user's verified contact, resolved at delivery from User.id (B-50).
const { notifyUser } = require('../platform/outbox/outbox.ts');

const nowIST = () => {
  const d = new Date();
  const utcMs = d.getTime() + d.getTimezoneOffset() * 60_000;
  const istMs = utcMs + 5.5 * 60 * 60_000;
  const ist   = new Date(istMs);
  return `${String(ist.getHours()).padStart(2, '0')}:${String(ist.getMinutes()).padStart(2, '0')}`;
};

/** Queues the reminders due at `time` (HH:MM, IST). Logs counts only — medicines are PHI. */
const fireReminders = async (time = nowIST()) => {
  try {
    const reminders = await prisma.medicationReminder.findMany({
      where: { active: true, deletedAt: null, reminderTimes: { has: time } },
    });
    for (const rem of reminders) {
      const message = `MediVault Reminder: Time to take ${rem.medicineName} (${rem.frequency})${rem.note ? ` – ${rem.note}` : ''}. Stay healthy!`;
      await notifyUser(prisma, {
        userId: rem.patientUserId,
        type: 'prescription',
        title: `Medicine Reminder: ${rem.medicineName}`,
        message,
        sms: true,
        metadata: { reminderId: rem.id, prescriptionId: rem.prescriptionId, reminderTime: time },
      });
    }
    if (reminders.length) logger.info(`[Reminder] queued ${reminders.length} reminder(s) for ${time} IST`);
  } catch (err) {
    logger.error(`[Reminder] fireReminders failed: ${err.message}`);
  }
};

const fireDailyDigest = async () => {
  try {
    const reminders = await prisma.medicationReminder.findMany({ where: { active: true, deletedAt: null } });
    const byPatient = {};
    for (const rem of reminders) {
      if (!byPatient[rem.patientUserId]) byPatient[rem.patientUserId] = { patientId: rem.patientId, medicines: [] };
      byPatient[rem.patientUserId].medicines.push(rem.medicineName);
    }

    for (const [userId, { medicines }] of Object.entries(byPatient)) {
      const unique = [...new Set(medicines)];
      const message = `Good morning! Today's medications: ${unique.join(', ')}. Take care and stay healthy!`;
      await notifyUser(prisma, {
        userId,
        type: 'prescription',
        title: 'Daily Medication Reminder',
        message,
        metadata: { type: 'daily_digest' },
      });
    }
    const n = Object.keys(byPatient).length;
    if (n) logger.info(`[Reminder] queued ${n} daily digest(s)`);
  } catch (err) {
    logger.error(`[Reminder] fireDailyDigest failed: ${err.message}`);
  }
};

// Scheduled by the worker (src/worker/index.ts) in the system context.
module.exports = { fireReminders, fireDailyDigest };
