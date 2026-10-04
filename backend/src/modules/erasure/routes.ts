// /api/v1/erasure-requests — a patient asks a hospital to erase data it holds
// (brief Phase 6.4). The hospital's admin decides against legal retention: a refusal
// or partial acceptance must name the retention rule relied on. The decision is
// recorded (admin audit + the patient is told); nothing is deleted automatically —
// any erasure that is accepted is carried out by the hospital outside this flow.
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { guardedRouter } from '../../platform/http/policy.ts';
import { cursorArgs, Id, Iso, page, route } from '../../platform/http/route.ts';
import { badRequest, conflict, notFound } from '../../platform/http/errors.ts';
import { adminActorOf, recordAdmin } from '../../platform/audit/admin.ts';
import { notifyUser } from '../../platform/outbox/outbox.ts';

export const erasureRouter = guardedRouter('backend/src/modules/erasure/routes.ts');

const STATUSES = ['SUBMITTED', 'ACCEPTED', 'PARTIALLY_ACCEPTED', 'REJECTED', 'WITHDRAWN'] as const;

const Request_ = z.object({
  id: z.string(),
  patientId: z.string(),
  hospital: z.object({ id: z.string(), name: z.string() }),
  scope: z.string(),
  reason: z.string(),
  status: z.enum(STATUSES),
  decidedAt: Iso.nullable(),
  outcome: z.string().nullable(),
  retentionBasis: z.string().nullable(),
  createdAt: Iso,
  version: z.number().int(),
});
const select = {
  id: true,
  patientId: true,
  hospital: { select: { id: true, name: true } },
  scope: true,
  reason: true,
  status: true,
  decidedAt: true,
  outcome: true,
  retentionBasis: true,
  createdAt: true,
  version: true,
} as const satisfies Prisma.ErasureRequestSelect;

route(erasureRouter, {
  method: 'POST',
  path: '/',
  summary: 'Ask a hospital to erase data it holds about me',
  action: 'self.write',
  resource: 'self',
  body: z.strictObject({
    hospitalId: Id,
    scope: z.string().trim().min(10, 'Say which data (at least 10 characters)').max(2000),
    reason: z.string().trim().min(10, 'Give a reason (at least 10 characters)').max(2000),
  }),
  response: Request_,
  handler: async ({ db, actor, body }) => {
    const hospital = await db.hospital.findFirst({
      where: { id: body.hospitalId, status: 'approved' },
      select: { id: true },
    });
    if (!hospital) throw notFound('Hospital');
    const open = await db.erasureRequest.count({
      where: { patientId: actor?.patientId as string, hospitalId: hospital.id, status: 'SUBMITTED' },
    });
    if (open) throw conflict('REQUEST_OPEN', 'You already have an open request with this hospital');
    return db.erasureRequest.create({
      data: {
        patientId: actor?.patientId as string,
        hospitalId: hospital.id,
        requestedBy: actor?.userId as string,
        scope: body.scope,
        reason: body.reason,
      },
      select,
    });
  },
});

route(erasureRouter, {
  method: 'GET',
  path: '/mine',
  summary: 'My erasure requests',
  action: 'self.read',
  resource: 'self',
  paginated: true,
  response: z.array(Request_),
  handler: async ({ db, actor, page: p }) =>
    page(
      await db.erasureRequest.findMany({
        where: { patientId: actor?.patientId as string },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select,
        ...cursorArgs(p),
      }),
      p.take,
    ),
});

route(erasureRouter, {
  method: 'POST',
  path: '/:id/withdraw',
  summary: 'Withdraw my request before it is decided',
  action: 'self.write',
  resource: ['erasure_request', 'params.id'],
  params: z.strictObject({ id: z.uuid() }),
  status: 200,
  response: Request_,
  handler: async ({ db, params }) => {
    const { count } = await db.erasureRequest.updateMany({
      where: { id: params.id, status: 'SUBMITTED' },
      data: { status: 'WITHDRAWN', version: { increment: 1 } },
    });
    if (!count) throw conflict('STATUS_CHANGED', 'The request has already been decided or withdrawn');
    return db.erasureRequest.findUniqueOrThrow({ where: { id: params.id }, select });
  },
});

route(erasureRouter, {
  method: 'GET',
  path: '/',
  summary: 'Erasure requests made to my hospital (hospital admin)',
  action: 'erasure.list',
  resource: 'tenant',
  query: z.strictObject({ status: z.enum(STATUSES).optional() }),
  paginated: true,
  response: z.array(Request_),
  handler: async ({ db, actor, query, page: p }) =>
    page(
      await db.erasureRequest.findMany({
        where: { hospitalId: actor?.activeHospitalId as string, ...(query.status && { status: query.status }) },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select,
        ...cursorArgs(p),
      }),
      p.take,
    ),
});

route(erasureRouter, {
  method: 'POST',
  path: '/:id/decision',
  summary: 'Decide an erasure request; a refusal or partial acceptance names the retention rule',
  action: 'erasure.review',
  resource: ['erasure_request', 'params.id'],
  params: z.strictObject({ id: z.uuid() }),
  body: z.strictObject({
    decision: z.enum(['ACCEPTED', 'PARTIALLY_ACCEPTED', 'REJECTED']),
    outcome: z.string().trim().min(10, 'Explain the outcome (at least 10 characters)').max(2000),
    retentionBasis: z.string().trim().min(5).max(500).optional(),
  }),
  status: 200,
  response: Request_,
  handler: async ({ db, req, actor, params, body }) => {
    if (body.decision !== 'ACCEPTED' && !body.retentionBasis) {
      throw badRequest('Name the legal retention rule that applies (retentionBasis)');
    }
    const { count } = await db.erasureRequest.updateMany({
      where: { id: params.id, status: 'SUBMITTED' },
      data: {
        status: body.decision,
        outcome: body.outcome,
        retentionBasis: body.retentionBasis ?? null,
        decidedBy: actor?.userId as string,
        decidedAt: new Date(),
        version: { increment: 1 },
      },
    });
    if (!count) throw conflict('STATUS_CHANGED', 'The request has already been decided or withdrawn');
    const { requestedBy, ...r } = await db.erasureRequest.findUniqueOrThrow({
      where: { id: params.id },
      select: { ...select, requestedBy: true },
    });
    await recordAdmin(db, adminActorOf(req), {
      action: 'erasure.decide',
      targetType: 'erasure_request',
      targetId: r.id,
      before: { status: 'SUBMITTED' },
      after: { status: r.status, retentionBasis: r.retentionBasis },
      reason: body.outcome,
    });
    await notifyUser(
      db,
      {
        userId: requestedBy,
        type: 'privacy',
        title: 'Your erasure request was decided',
        message: `${r.hospital.name} has decided your erasure request. Open MediVault to see the outcome.`,
        metadata: { erasureRequestId: r.id },
        email: { subject: 'MediVault — erasure request decided' },
      },
      r.hospital.id,
    );
    return r;
  },
});
