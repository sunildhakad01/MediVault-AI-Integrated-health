// /api/v1/claims — insurance / TPA claims of the active hospital. A claim moves
// through a fixed state machine, one compare-and-set step at a time:
//   draft → submitted → in_review → approved | partially_approved | rejected
//   approved | partially_approved → settled;  submitted → rejected
// Rejection and partial approval need a reason; approved amounts are integer
// paise and never exceed the claim; the claim never exceeds its invoice.
import { z } from 'zod';
import type { ClaimStatus, Prisma } from '@prisma/client';
import { guardedRouter } from '../../platform/http/policy.ts';
import { cursorArgs, Id, Iso, IsoOpt, page, route } from '../../platform/http/route.ts';
import { badRequest, conflict, notFound } from '../../platform/http/errors.ts';

export const claimsRouter = guardedRouter('backend/src/modules/claims/routes.ts');

const STATUSES = ['draft', 'submitted', 'in_review', 'approved', 'partially_approved', 'rejected', 'settled'] as const;
export const TRANSITIONS: Record<ClaimStatus, readonly ClaimStatus[]> = {
  draft: ['submitted'],
  submitted: ['in_review', 'rejected'],
  in_review: ['approved', 'partially_approved', 'rejected'],
  approved: ['settled'],
  partially_approved: ['settled'],
  rejected: [],
  settled: [],
};

const Claim = z.object({
  id: z.string(),
  tpaName: z.string(),
  policyNumber: z.string(),
  status: z.enum(STATUSES),
  claimAmountPaise: z.number().int(),
  approvedAmountPaise: z.number().int().nullable(),
  patient: z.object({ id: z.string(), uniquePatientId: z.string(), fullName: z.string() }).nullable(),
  invoiceId: z.string().nullable(),
  remarks: z.string().nullable(),
  submittedAt: IsoOpt,
  settledAt: IsoOpt,
  createdAt: Iso,
  version: z.number().int(),
});
const select = {
  id: true,
  tpaName: true,
  policyNumber: true,
  status: true,
  claimAmountPaise: true,
  approvedAmountPaise: true,
  patient: { select: { id: true, uniquePatientId: true, fullName: true } },
  invoiceId: true,
  remarks: true,
  submittedAt: true,
  settledAt: true,
  createdAt: true,
  version: true,
} as const satisfies Prisma.InsuranceClaimSelect;

route(claimsRouter, {
  method: 'GET',
  path: '/',
  summary: 'Claims of the active hospital',
  action: 'billing.read',
  resource: 'tenant',
  paginated: true,
  query: z.strictObject({ status: z.enum(STATUSES).optional() }),
  response: z.array(Claim),
  handler: async ({ db, actor, query, page: p }) => {
    const rows = await db.insuranceClaim.findMany({
      where: {
        hospitalId: actor?.activeHospitalId as string,
        deletedAt: null,
        ...(query.status && { status: query.status }),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select,
      ...cursorArgs(p),
    });
    return page(rows, p.take);
  },
});

route(claimsRouter, {
  method: 'POST',
  path: '/',
  summary: 'Open a claim (draft)',
  action: 'billing.write',
  resource: 'tenant',
  idempotent: true,
  body: z.strictObject({
    tpaName: z.string().trim().min(2).max(200),
    policyNumber: z.string().trim().min(3).max(64),
    claimAmountPaise: z.number().int().min(1).max(1_000_000_000),
    invoiceId: Id.optional(),
    patientId: Id.optional(),
    remarks: z.string().trim().max(1000).optional(),
  }),
  response: Claim,
  handler: async ({ db, actor, body }) => {
    const hospitalId = actor?.activeHospitalId as string;
    let patientId: string | null = null;
    if (body.patientId) {
      const p = await db.patient.findFirst({
        where: { OR: [{ id: body.patientId }, { uniquePatientId: body.patientId }] },
        select: { id: true },
      });
      if (!p) throw notFound('Patient');
      patientId = p.id;
    }
    if (body.invoiceId) {
      const inv = await db.invoice.findFirst({
        where: { id: body.invoiceId, hospitalId, deletedAt: null },
        select: { patientId: true, totalPaise: true },
      });
      if (!inv) throw notFound('Invoice');
      if (patientId && inv.patientId !== patientId) throw badRequest('The invoice belongs to another patient');
      if (body.claimAmountPaise > inv.totalPaise) throw badRequest('The claim cannot exceed the invoice total');
      patientId = inv.patientId;
    }
    return db.insuranceClaim
      .create({
        data: {
          hospitalId,
          tpaName: body.tpaName,
          policyNumber: body.policyNumber,
          claimAmountPaise: body.claimAmountPaise,
          invoiceId: body.invoiceId ?? null,
          patientId,
          remarks: body.remarks ?? null,
        },
        select,
      })
      .catch((err: unknown) => {
        if ((err as { code?: string }).code === 'P2002')
          throw conflict('ALREADY_CLAIMED', 'This invoice already has a claim');
        throw err;
      });
  },
});

route(claimsRouter, {
  method: 'POST',
  path: '/:id/transition',
  summary: 'Move a claim to its next status (reason required for rejection and partial approval)',
  action: 'billing.write',
  resource: ['insurance_claim', 'params.id'],
  params: z.strictObject({ id: Id }),
  body: z.strictObject({
    from: z.enum(STATUSES),
    to: z.enum(STATUSES),
    reason: z.string().trim().min(5).max(1000).optional(),
    approvedAmountPaise: z.number().int().min(0).max(1_000_000_000).optional(),
  }),
  status: 200,
  response: Claim,
  handler: async ({ db, params, body }) => {
    if (!TRANSITIONS[body.from].includes(body.to)) throw badRequest(`A ${body.from} claim cannot become ${body.to}`);
    if ((body.to === 'rejected' || body.to === 'partially_approved') && !body.reason)
      throw badRequest('Give the reason');
    const claim = await db.insuranceClaim.findFirst({
      where: { id: params.id, deletedAt: null },
      select: { claimAmountPaise: true },
    });
    if (!claim) throw notFound('Claim');
    const data: Prisma.InsuranceClaimUpdateManyMutationInput = { status: body.to, version: { increment: 1 } };
    if (body.to === 'approved') data.approvedAmountPaise = body.approvedAmountPaise ?? claim.claimAmountPaise;
    if (body.to === 'partially_approved') {
      if (body.approvedAmountPaise === undefined || body.approvedAmountPaise >= claim.claimAmountPaise)
        throw badRequest('A partial approval needs an approved amount below the claim');
      data.approvedAmountPaise = body.approvedAmountPaise;
    }
    if (data.approvedAmountPaise !== undefined && (data.approvedAmountPaise as number) > claim.claimAmountPaise)
      throw badRequest('The approved amount cannot exceed the claim');
    if (body.to === 'submitted') data.submittedAt = new Date();
    if (body.to === 'settled') data.settledAt = new Date();
    if (body.reason) data.remarks = body.reason;
    const { count } = await db.insuranceClaim.updateMany({ where: { id: params.id, status: body.from }, data });
    if (!count) throw conflict('STATUS_CHANGED', 'The claim was changed elsewhere. Reload and try again.');
    return db.insuranceClaim.findUniqueOrThrow({ where: { id: params.id }, select });
  },
});
