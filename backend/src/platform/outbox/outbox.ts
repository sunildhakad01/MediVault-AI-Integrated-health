// Transactional outbox (brief §6 Phase 5.5): side effects (notifications,
// e-mail, SMS) are written as rows INSIDE the request transaction and
// delivered by the worker after COMMIT — never inside the transaction, never
// fire-and-forget. A rolled-back request therefore sends nothing.
import type { Prisma, PrismaClient } from '@prisma/client';
import { currentTx } from '../db/requestTx.ts';
import { seal } from '../crypto/secretbox.ts';

type Tx = Prisma.TransactionClient | PrismaClient;

export type Topic = 'notification' | 'invite.email' | 'document.render';

export interface NotificationEvent {
  /** User.id only — contact details are resolved at delivery (B-50). */
  userId: string;
  type: string;
  title: string;
  message: string;
  metadata?: Record<string, unknown>;
  /** Also send by SMS to the user's verified mobile (or patient phone). */
  sms?: boolean;
  /** Also send by e-mail to the user's address. */
  email?: { subject: string; html?: string };
}

/**
 * Writes one event. With a `dedupeKey`, an event already written under the same key makes
 * this a no-op (scheduled jobs can run on any worker and can be retried). Returns whether
 * a row was written.
 */
export async function enqueue(
  db: Tx,
  topic: Topic,
  payload: object,
  hospitalId: string | null = null,
  dedupeKey: string | null = null,
): Promise<boolean> {
  const tx = (currentTx() as Tx | null) ?? db;
  const { count } = await tx.outboxEvent.createMany({
    data: { topic, payload: payload as Prisma.InputJsonValue, hospitalId, dedupeKey },
    ...(dedupeKey && { skipDuplicates: true }),
  });
  return count === 1;
}

export const notifyUser = (
  db: Tx,
  n: NotificationEvent,
  hospitalId: string | null = null,
  dedupeKey: string | null = null,
) => enqueue(db, 'notification', n, hospitalId, dedupeKey);

export const INVITE_CONTEXT = 'outbox:invite.email';

export interface InviteEmailEvent {
  /** The single-use invite token, sealed under the KEK (never stored in clear). */
  sealedToken: string;
  keyId: string;
  email: string;
  role: string;
  hospitalId: string | null;
}

/** Queues the invitation e-mail; the worker sends it only if the request commits. */
export function queueInviteEmail(db: Tx, token: string, email: string, role: string, hospitalId: string | null) {
  const { ciphertext, keyId } = seal(token, INVITE_CONTEXT);
  const event: InviteEmailEvent = { sealedToken: ciphertext.toString('base64'), keyId, email, role, hospitalId };
  return enqueue(db, 'invite.email', event, hospitalId);
}

const BACKOFF_MS = [5_000, 30_000, 120_000, 600_000, 1_800_000];
export const MAX_ATTEMPTS = BACKOFF_MS.length;

export interface Claimed {
  id: string;
  topic: string;
  payload: unknown;
  attempts: number;
}

/**
 * Claims up to `limit` due events by leasing them for 5 minutes (so a crashed
 * worker's events come back), using SKIP LOCKED so several workers never share one.
 */
export async function claim(tx: Prisma.TransactionClient, limit = 50): Promise<Claimed[]> {
  return tx.$queryRaw<Claimed[]>`
    UPDATE outbox_events o SET "availableAt" = now() + interval '5 minutes', "attempts" = o."attempts" + 1
    WHERE o.id IN (
      SELECT id FROM outbox_events
      WHERE "processedAt" IS NULL AND "availableAt" <= now() AND "attempts" < ${MAX_ATTEMPTS}
      ORDER BY seq LIMIT ${limit} FOR UPDATE SKIP LOCKED)
    RETURNING o.id, o.topic, o.payload, o.attempts`;
}

export async function markDone(db: PrismaClient, id: string) {
  await db.outboxEvent.update({ where: { id }, data: { processedAt: new Date(), lastError: null } });
}

export async function markFailed(db: PrismaClient, e: Claimed, error: string) {
  const delay = BACKOFF_MS[Math.min(e.attempts - 1, BACKOFF_MS.length - 1)] ?? 60_000;
  await db.outboxEvent.update({
    where: { id: e.id },
    data: { lastError: error.slice(0, 2000), availableAt: new Date(Date.now() + delay) },
  });
}
