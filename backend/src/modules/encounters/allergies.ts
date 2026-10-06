// The clinician's allergy review (brief §7.0.2, §7.0.6 rule 4): add entries, inactivate
// entries with a reason, then state the outcome. Each outcome must match the active list —
// empty is never "no known allergies". Shared by the encounter and the prescription drawer.
import { z } from 'zod';
import type { Prisma, PrismaClient } from '@prisma/client';
import { conflict, notFound } from '../../platform/http/errors.ts';

type Db = PrismaClient | Prisma.TransactionClient;

const NewAllergy = z.strictObject({
  substanceText: z.string().trim().min(1).max(200),
  reaction: z.string().trim().max(500).optional(),
  severity: z.enum(['MILD', 'MODERATE', 'SEVERE', 'UNKNOWN']).default('UNKNOWN'),
  certainty: z.enum(['CONFIRMED', 'SUSPECTED']).default('CONFIRMED'),
});

const fields = {
  outcome: z.enum(['NO_KNOWN_ALLERGIES', 'KNOWN_ALLERGIES', 'CONFIRMED_UNCHANGED']),
  add: z.array(NewAllergy).max(20).default([]),
  inactivate: z
    .array(z.strictObject({ id: z.uuid(), reason: z.string().trim().min(5).max(300) }))
    .max(20)
    .default([]),
};
export const AllergyReviewBody = z.strictObject(fields);
export type AllergyReviewInput = z.infer<typeof AllergyReviewBody>;

export const AllergyReviewOut = z.object({
  allergyStatus: z.string(),
  outcome: z.string(),
  reviewedAt: z.union([z.date(), z.string()]).transform((v) => (v instanceof Date ? v.toISOString() : v)),
  activeAllergies: z.number().int(),
});

export async function recordAllergyReview(
  db: Db,
  who: { patientId: string; hospitalId: string; encounterId: string | null; userId: string },
  body: AllergyReviewInput,
) {
  const now = new Date();
  for (const x of body.inactivate) {
    const { count } = await db.patientAllergy.updateMany({
      where: { id: x.id, patientId: who.patientId, active: true },
      data: {
        active: false,
        inactivatedBy: who.userId,
        inactivatedAt: now,
        inactivatedReason: x.reason,
        version: { increment: 1 },
      },
    });
    if (!count) throw notFound('Active allergy');
  }
  if (body.add.length)
    await db.patientAllergy.createMany({
      data: body.add.map((a) => ({
        ...a,
        patientId: who.patientId,
        hospitalId: who.hospitalId,
        recordedBy: who.userId,
      })),
    });
  const patient = await db.patient.findUniqueOrThrow({ where: { id: who.patientId }, select: { allergyStatus: true } });
  const active = await db.patientAllergy.count({ where: { patientId: who.patientId, active: true } });
  if (body.outcome === 'NO_KNOWN_ALLERGIES' && active > 0)
    throw conflict(
      'ALLERGIES_RECORDED',
      'Active allergies are recorded — inactivate them with a reason, or choose "known allergies"',
    );
  if (body.outcome === 'KNOWN_ALLERGIES' && active === 0)
    throw conflict('NO_ALLERGIES_RECORDED', 'Add the allergy before recording "known allergies"');
  if (body.outcome === 'CONFIRMED_UNCHANGED') {
    if (patient.allergyStatus === 'NOT_YET_ASSESSED')
      throw conflict('NOT_YET_ASSESSED', 'Allergies have not been assessed yet — record the outcome');
    if (body.add.length || body.inactivate.length)
      throw conflict('LIST_CHANGED', 'The list changed — record the new outcome instead of "unchanged"');
  }
  const status = body.outcome === 'CONFIRMED_UNCHANGED' ? patient.allergyStatus : body.outcome;
  await db.patient.update({
    where: { id: who.patientId },
    data: { allergyStatus: status, allergyStatusRecordedAt: now, allergyStatusRecordedBy: who.userId },
  });
  const review = await db.allergyReview.create({
    data: {
      patientId: who.patientId,
      hospitalId: who.hospitalId,
      encounterId: who.encounterId,
      outcome: body.outcome,
      reviewedBy: who.userId,
      reviewedAt: now,
    },
  });
  return { allergyStatus: status, outcome: review.outcome, reviewedAt: review.reviewedAt, activeAllergies: active };
}
