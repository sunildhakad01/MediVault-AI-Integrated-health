// Access audit (brief §6 Phase 4.5, B-21): one row per PHI read or write,
// written IN THE SAME TRANSACTION as the data access (a failed insert fails the
// request), and one row per denial (written on its own — the request is refused).
import { createHash } from 'node:crypto';
import type { AuditAction, Prisma, PrismaClient } from '@prisma/client';
import type { ActorContext, Basis } from '../authz/engine.ts';

type Tx = Prisma.TransactionClient | PrismaClient;

export interface AccessEntry {
  requestId: string | null;
  actor: Pick<ActorContext, 'userId' | 'role' | 'activeHospitalId'> | null;
  patientId: string | null;
  resourceType: string;
  resourceId: string | null;
  action: AuditAction;
  purpose: string | null;
  basis: Basis;
  consentGrantId: string | null;
  breakGlassId: string | null;
  decision: 'ALLOW' | 'DENY';
  denyReason?: string | null;
  ip: string | null;
  userAgent: string | null;
  resultCount?: number | null;
  beforeHash?: string | null;
  afterHash?: string | null;
}

export const sha256 = (value: unknown) =>
  createHash('sha256')
    .update(typeof value === 'string' ? value : JSON.stringify(value))
    .digest('hex');

/** IPv4-mapped IPv6 addresses are stored as plain IPv4; anything unparsable as NULL. */
function inet(ip: string | null): string | null {
  if (!ip) return null;
  const v = ip.startsWith('::ffff:') ? ip.slice(7) : ip;
  return /^[0-9a-fA-F:.]+$/.test(v) ? v : null;
}

export async function recordAccess(tx: Tx, e: AccessEntry): Promise<void> {
  // createMany: a plain INSERT. create() adds RETURNING, which RLS would refuse for
  // rows the writer may append but not read back (e.g. a denial with no tenant context).
  await tx.accessAudit.createMany({
    data: {
      requestId: e.requestId,
      actorUserId: e.actor?.userId ?? null,
      actorRole: e.actor?.role ?? 'anonymous',
      actingHospitalId: e.actor?.activeHospitalId ?? null,
      patientId: e.patientId,
      resourceType: e.resourceType,
      resourceId: e.resourceId?.slice(0, 100) ?? null,
      action: e.action,
      purpose: e.purpose,
      basis: e.basis,
      consentGrantId: e.consentGrantId,
      breakGlassId: e.breakGlassId,
      decision: e.decision,
      denyReason: e.decision === 'DENY' ? (e.denyReason ?? 'denied').slice(0, 200) : null,
      ip: inet(e.ip),
      userAgentHash: e.userAgent ? sha256(e.userAgent) : null,
      resultCount: e.resultCount ?? null,
      beforeHash: e.beforeHash ?? null,
      afterHash: e.afterHash ?? null,
    },
  });
}
