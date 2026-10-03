// Outbox delivery (worker). Each step is safe to retry: the in-app notification
// is keyed by the outbox event id, so a retry after a failed e-mail does not
// create a second one.
import type { PrismaClient } from '@prisma/client';
import notifications from '../../services/notification.service.js';
import { legacyUserType } from '../auth/policy.ts';
import type { Claimed, NotificationEvent } from './outbox.ts';

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

async function deliverNotification(db: PrismaClient, eventId: string, n: NotificationEvent) {
  const user = await db.user.findUnique({
    where: { userId: n.userId },
    select: { email: true, mobile: true, role: true, isActive: true, patient: { select: { phone: true } } },
  });
  if (!user) throw new Error('notification addressed to an unknown user');
  const already = await db.notification.count({
    where: { userId: n.userId, metadata: { path: ['outboxId'], equals: eventId } },
  });
  if (!already) {
    await db.notification.create({
      data: {
        userId: n.userId,
        userType: legacyUserType(user.role),
        type: n.type,
        title: n.title,
        message: n.message,
        metadata: { ...(n.metadata ?? {}), outboxId: eventId },
      },
    });
  }
  if (!user.isActive) return;
  if (n.sms) {
    const phone = user.mobile ?? user.patient?.phone;
    if (phone) await notifications.sendSMS(phone, n.message);
  }
  if (n.email && user.email) {
    await notifications.sendEmail(user.email, n.email.subject, n.email.html ?? `<p>${escape(n.message)}</p>`);
  }
}

export async function deliver(db: PrismaClient, e: Claimed): Promise<void> {
  if (e.topic === 'notification') return deliverNotification(db, e.id, e.payload as NotificationEvent);
  throw new Error(`unknown outbox topic ${e.topic}`);
}
