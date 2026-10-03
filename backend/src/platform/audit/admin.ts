// Administrative audit (brief §6 Phase 4.7): every administrative mutation with
// the real actor and a before/after diff, appended to `admin_audit` (sealed into
// the same hash chain as access audit). Written inside the request transaction.
import { createHash } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import { currentTx } from '../db/requestTx.ts';

type Tx = Prisma.TransactionClient | PrismaClient;

export interface AdminActor {
  userId: string;
  role: string;
  activeHospitalId?: string | null;
  ip?: string | null;
  userAgent?: string | null;
  requestId?: string | null;
}

export interface AdminEntry {
  action: string;
  targetType: string;
  targetId?: string | null;
  before?: unknown;
  after?: unknown;
  reason?: string | null;
}

// Never copied into the audit trail.
const REDACT = /hash|secret|password|pin|token|otp|ciphertext/i;

/** JSON-safe copy without credential material; keeps only the fields that changed when both sides are objects. */
export function auditSnapshot(value: unknown): Prisma.InputJsonValue | undefined {
  if (value === undefined || value === null) return undefined;
  return JSON.parse(
    JSON.stringify(value, (k, v) => {
      if (k && REDACT.test(k)) return '[redacted]';
      if (typeof v === 'bigint') return v.toString();
      return v;
    }),
  ) as Prisma.InputJsonValue;
}

export function diff(
  before: Record<string, unknown> | null | undefined,
  after: Record<string, unknown> | null | undefined,
) {
  if (!before || !after) return { before: auditSnapshot(before), after: auditSnapshot(after) };
  const b: Record<string, unknown> = {};
  const a: Record<string, unknown> = {};
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) {
      b[key] = before[key];
      a[key] = after[key];
    }
  }
  return { before: auditSnapshot(b), after: auditSnapshot(a) };
}

export async function recordAdmin(db: Tx, actor: AdminActor, e: AdminEntry): Promise<void> {
  const tx = (currentTx() as Tx | null) ?? db;
  const changes =
    e.before !== undefined && e.after !== undefined && typeof e.before === 'object' && typeof e.after === 'object'
      ? diff(e.before as Record<string, unknown>, e.after as Record<string, unknown>)
      : { before: auditSnapshot(e.before), after: auditSnapshot(e.after) };
  const ip = actor.ip?.startsWith('::ffff:') ? actor.ip.slice(7) : actor.ip;
  // Plain INSERT (no RETURNING): appending must not depend on being able to read the row.
  await tx.adminAudit.createMany({
    data: {
      requestId: actor.requestId ?? null,
      actorUserId: actor.userId,
      actorRole: actor.role,
      actingHospitalId: actor.activeHospitalId ?? null,
      action: e.action.slice(0, 100),
      targetType: e.targetType.slice(0, 60),
      targetId: e.targetId?.slice(0, 100) ?? null,
      before: changes.before,
      after: changes.after,
      reason: e.reason?.slice(0, 1000) ?? null,
      ip: ip && /^[0-9a-fA-F:.]+$/.test(ip) ? ip : null,
      userAgentHash: actor.userAgent ? createHash('sha256').update(actor.userAgent).digest('hex') : null,
    },
  });
}

/** Builds the actor fields from an Express request that passed the policy layer. */
export function adminActorOf(req: {
  actor?: { userId: string; role: string; activeHospitalId: string | null };
  policyActor?: { activeHospitalId: string | null } | null;
  ip?: string;
  id?: string;
  get?: (h: string) => string | undefined;
  adminAudited?: boolean;
}): AdminActor {
  if (!req.actor) throw new Error('admin audit outside an authenticated request');
  // The handler records its own before/after: the policy layer's generic row is skipped.
  req.adminAudited = true;
  return {
    userId: req.actor.userId,
    role: req.actor.role,
    activeHospitalId: req.policyActor?.activeHospitalId ?? req.actor.activeHospitalId,
    ip: req.ip ?? null,
    userAgent: req.get?.('user-agent') ?? null,
    requestId: req.id ?? null,
  };
}
