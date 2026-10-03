// Record-level consent (brief §3.4, B-06, B-39). A grant covers
// (grantee user or hospital, patient, categories, purpose, time window).
// History is append-only (enforced by triggers): a grant is only ever revoked;
// narrowing or extending creates a NEW grant and revokes the old one, and every
// change writes a ConsentEvent. Decisions are never cached (engine reads the DB
// on every request through mv_consent_lookup).
import type { ConsentCategory, ConsentPurpose, Prisma, PrismaClient } from '@prisma/client';

type Tx = Prisma.TransactionClient | PrismaClient;

export const ALL_CATEGORIES: readonly ConsentCategory[] = [
  'DEMOGRAPHICS',
  'ENCOUNTERS',
  'DIAGNOSES',
  'PRESCRIPTIONS',
  'LAB',
  'IMAGING',
  'DOCUMENTS',
  'CLINICAL_PHOTOS',
  'NUTRITION',
  'DERMATOLOGY',
  'DENTAL',
  'PHYSIOTHERAPY',
  'PSYCHOLOGY_SUMMARY',
  'PSYCHOTHERAPY_NOTES',
  'BILLING',
];
/** §3.4 default: everything except psychotherapy process notes, which no general grant covers. */
export const DEFAULT_CATEGORIES: readonly ConsentCategory[] = ALL_CATEGORIES.filter((c) => c !== 'PSYCHOTHERAPY_NOTES');
export const PURPOSES: readonly ConsentPurpose[] = [
  'TREATMENT',
  'CARE_COORDINATION',
  'BILLING',
  'PATIENT_REQUESTED_SHARE',
];

export interface GrantInput {
  patientId: string;
  granteeUserId?: string | null;
  granteeHospitalId?: string | null;
  categories?: readonly ConsentCategory[];
  purpose?: ConsentPurpose;
  validFrom?: Date;
  validUntil?: Date | null;
  sourceAppointmentId?: string | null;
  actorUserId: string;
  source?: string;
}

export class ConsentInputError extends Error {
  readonly status = 400;
}

export function validateCategories(input: unknown): ConsentCategory[] {
  if (input === undefined) return [...DEFAULT_CATEGORIES];
  if (!Array.isArray(input) || input.length === 0 || input.length > ALL_CATEGORIES.length) {
    throw new ConsentInputError('categories must be a non-empty list');
  }
  const out = [...new Set(input)];
  for (const c of out)
    if (!ALL_CATEGORIES.includes(c as ConsentCategory)) throw new ConsentInputError(`unknown category ${String(c)}`);
  if (out.includes('PSYCHOTHERAPY_NOTES') && out.length > 1) {
    // §7.4: process notes are never part of a general grant.
    throw new ConsentInputError('PSYCHOTHERAPY_NOTES can only be granted on its own');
  }
  return out as ConsentCategory[];
}

export async function grantConsent(tx: Tx, g: GrantInput) {
  if (!g.granteeUserId && !g.granteeHospitalId)
    throw new ConsentInputError('a grantee (clinician or hospital) is required');
  const validFrom = g.validFrom ?? new Date();
  if (g.validUntil && g.validUntil <= validFrom) throw new ConsentInputError('validUntil must be in the future');
  const grant = await tx.consentGrant.create({
    data: {
      patientId: g.patientId,
      granteeUserId: g.granteeUserId ?? null,
      granteeHospitalId: g.granteeHospitalId ?? null,
      categories: [...(g.categories ?? DEFAULT_CATEGORIES)],
      purpose: g.purpose ?? 'TREATMENT',
      validFrom,
      validUntil: g.validUntil ?? null,
      sourceAppointmentId: g.sourceAppointmentId ?? null,
      grantedBy: g.actorUserId,
    },
  });
  await tx.consentEvent.create({
    data: {
      grantId: grant.id,
      patientId: g.patientId,
      type: 'GRANTED',
      actorUserId: g.actorUserId,
      details: {
        source: g.source ?? 'patient',
        categories: grant.categories,
        purpose: grant.purpose,
        validUntil: grant.validUntil,
      },
    },
  });
  return grant;
}

/** Revokes one grant (effective on the next request). Returns null when it was not live. */
export async function revokeConsent(tx: Tx, grantId: string, patientId: string, actorUserId: string, reason: string) {
  // Compare-and-set: of two concurrent revocations exactly one succeeds (one REVOKED event).
  const { count } = await tx.consentGrant.updateMany({
    where: { id: grantId, patientId, revokedAt: null },
    data: { revokedAt: new Date(), revokedBy: actorUserId, revokeReason: reason.slice(0, 500) },
  });
  if (!count) return null;
  const revoked = await tx.consentGrant.findUniqueOrThrow({ where: { id: grantId } });
  await tx.consentEvent.create({ data: { grantId, patientId, type: 'REVOKED', actorUserId, details: { reason } } });
  return revoked;
}

/** Narrow or extend: a new grant with the changed scope; the old one is revoked as superseded. */
export async function replaceConsent(
  tx: Tx,
  grantId: string,
  patientId: string,
  actorUserId: string,
  changes: { categories?: ConsentCategory[]; validUntil?: Date | null },
) {
  const old = await tx.consentGrant.findFirst({ where: { id: grantId, patientId, revokedAt: null } });
  if (!old) return null;
  const categories = changes.categories ?? old.categories;
  const validUntil = changes.validUntil === undefined ? old.validUntil : changes.validUntil;
  const narrower =
    categories.length < old.categories.length ||
    (validUntil !== null && (old.validUntil === null || validUntil < old.validUntil));
  const { count } = await tx.consentGrant.updateMany({
    where: { id: old.id, revokedAt: null },
    data: { revokedAt: new Date(), revokedBy: actorUserId, revokeReason: 'superseded by a changed grant' },
  });
  if (!count) return null; // changed concurrently
  const next = await tx.consentGrant.create({
    data: {
      patientId,
      granteeUserId: old.granteeUserId,
      granteeHospitalId: old.granteeHospitalId,
      categories,
      purpose: old.purpose,
      validUntil,
      sourceAppointmentId: old.sourceAppointmentId,
      grantedBy: actorUserId,
    },
  });
  await tx.consentEvent.create({
    data: {
      grantId: next.id,
      patientId,
      type: narrower ? 'NARROWED' : 'EXTENDED',
      actorUserId,
      details: { replaces: old.id, categories, validUntil },
    },
  });
  return next;
}

export const grantStatus = (g: { revokedAt: Date | null; validUntil: Date | null }) =>
  g.revokedAt ? 'revoked' : g.validUntil && g.validUntil <= new Date() ? 'expired' : 'active';
