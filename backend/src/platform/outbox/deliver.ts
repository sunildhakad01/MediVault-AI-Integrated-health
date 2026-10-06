// Outbox delivery (worker). Each step is safe to retry: the in-app notification
// is keyed by the outbox event id, so a retry after a failed e-mail does not
// create a second one.
import type { PrismaClient } from '@prisma/client';
import { sendEmailStrict, sendSmsStrict } from '../outbound/messaging.ts';
import { legacyUserType } from '../auth/policy.ts';
import type { Role } from '@prisma/client';
import { open } from '../crypto/secretbox.ts';
import { inviteLink } from '../auth/invites.ts';
import { inviteEmail } from '../../modules/auth/delivery.ts';
import { INVITE_CONTEXT, type Claimed, type InviteEmailEvent, type NotificationEvent } from './outbox.ts';
import { renderDocument, type RenderEvent } from '../../modules/documents/render.ts';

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
    if (phone) await sendSmsStrict(phone, n.message);
  }
  if (n.email && user.email) {
    await sendEmailStrict(user.email, n.email.subject, n.email.html ?? `<p>${escape(n.message)}</p>`);
  }
}

async function deliverInviteEmail(db: PrismaClient, e: InviteEmailEvent) {
  const token = open(Buffer.from(e.sealedToken, 'base64'), INVITE_CONTEXT, e.keyId).toString('utf8');
  const hospital = e.hospitalId
    ? await db.hospital.findUnique({ where: { id: e.hospitalId }, select: { name: true } })
    : null;
  const { subject, html } = inviteEmail(inviteLink(token), e.role as Role, hospital?.name ?? null);
  await sendEmailStrict(e.email, subject, html);
}

export async function deliver(db: PrismaClient, e: Claimed): Promise<void> {
  if (e.topic === 'notification') return deliverNotification(db, e.id, e.payload as NotificationEvent);
  if (e.topic === 'invite.email') return deliverInviteEmail(db, e.payload as InviteEmailEvent);
  if (e.topic === 'document.render') {
    await renderDocument(db, e.payload as RenderEvent);
    return;
  }
  throw new Error(`unknown outbox topic ${e.topic}`);
}
