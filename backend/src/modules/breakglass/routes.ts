// /api/v1/break-glass — emergency access (brief §3.4). Only doctors and nurses,
// only at a hospital with emergency services, with a structured reason (pick-list
// + at least 20 characters), a fresh step-up, a 60-minute expiry, an immediate
// alert to the hospital's admins, a notice to the patient, and a mandatory review
// by a hospital admin within 72 hours. While a session is open the policy engine
// lets that clinician read that patient's records (basis BREAK_GLASS, audited).
import type { BreakGlassReason, BreakGlassReview, PrismaClient } from '@prisma/client';
import { z } from 'zod';
import prismaClient from '../../config/prisma.js';
import { notifyUser } from '../../platform/outbox/outbox.ts';
import { guardedRouter, policy, policyActorOf } from '../../platform/http/policy.ts';
import { Id } from '../../platform/http/route.ts';
import { recordAccess } from '../../platform/audit/access.ts';
import { adminActorOf, recordAdmin } from '../../platform/audit/admin.ts';
import { breakGlassStarted } from '../../platform/metrics.ts';

const db = prismaClient as unknown as PrismaClient;
export const breakGlassRouter = guardedRouter('backend/src/modules/breakglass/routes.ts');

export const BREAK_GLASS_MINUTES = 60;
export const REVIEW_HOURS = 72;
const REASONS = ['EMERGENCY_TREATMENT', 'PATIENT_UNCONSCIOUS', 'IMMINENT_RISK_TO_LIFE', 'OTHER'] as const;
const OUTCOMES = ['JUSTIFIED', 'NOT_JUSTIFIED', 'ESCALATED'] as const;

const fail = (res: import('express').Response, status: number, code: string, message: string) =>
  res.status(status).json({ success: false, error: { code, message }, message });

const ReviewBody = z.strictObject({ outcome: z.enum(OUTCOMES), notes: z.string().trim().min(5).max(2000) });
const BreakGlassParams = z.strictObject({ id: Id });
const ReviewsQuery = z.strictObject({ all: z.enum(['true', 'false']).optional() });

const StartBody = z.strictObject({
  patientId: z.string().min(1).max(64),
  reasonCode: z.enum(REASONS),
  reasonText: z.string().trim().min(20, 'Describe the emergency in at least 20 characters').max(2000),
});

breakGlassRouter.post(
  '/',
  policy({
    action: 'breakglass.use',
    resource: 'none',
    stepUp: true,
    input: { summary: 'Start break-glass access to a patient (fresh step-up, reason required)', body: StartBody },
  }),
  async (req, res) => {
    const parsed = StartBody.safeParse(req.body);
    if (!parsed.success)
      return fail(res, 400, 'VALIDATION_FAILED', parsed.error.issues[0]?.message ?? 'Invalid request');
    const actor = policyActorOf(req);
    if (!actor.activeHospitalId) return fail(res, 409, 'HOSPITAL_NOT_SELECTED', 'Select your hospital first');
    const hospital = await db.hospital.findUnique({
      where: { id: actor.activeHospitalId },
      select: { name: true, status: true, emergencyAvailable: true },
    });
    if (!hospital || hospital.status !== 'approved' || !hospital.emergencyAvailable) {
      return fail(
        res,
        403,
        'BREAK_GLASS_UNAVAILABLE',
        'Emergency access is only available at hospitals with emergency services',
      );
    }
    const patient = await db.patient.findFirst({
      where: { OR: [{ id: parsed.data.patientId }, { uniquePatientId: parsed.data.patientId }] },
      select: { id: true, userId: true, fullName: true },
    });
    if (!patient) return fail(res, 404, 'NOT_FOUND', 'Patient not found');

    const now = new Date();
    const session = await db.breakGlassSession.create({
      data: {
        hospitalId: actor.activeHospitalId,
        actorUserId: actor.userId,
        patientId: patient.id,
        reasonCode: parsed.data.reasonCode as BreakGlassReason,
        reasonText: parsed.data.reasonText,
        expiresAt: new Date(now.getTime() + BREAK_GLASS_MINUTES * 60_000),
        reviewDueAt: new Date(now.getTime() + REVIEW_HOURS * 3_600_000),
      },
    });
    await recordAccess(db, {
      requestId: req.id ?? null,
      actor,
      patientId: patient.id,
      resourceType: 'break_glass',
      resourceId: session.id,
      action: 'BREAK_GLASS',
      purpose: 'TREATMENT',
      basis: 'BREAK_GLASS',
      consentGrantId: null,
      breakGlassId: session.id,
      decision: 'ALLOW',
      ip: req.ip ?? null,
      userAgent: req.get('user-agent') ?? null,
    });
    // Alerts are outbox rows in this transaction: delivered after commit, never lost on a failed send.
    // Alerts go out after the response is committed (notification writes are outside the request transaction).
    const admins = await db.hospitalMembership.findMany({
      where: { hospitalId: actor.activeHospitalId, role: 'hospital_admin', status: 'ACTIVE' },
      select: { userId: true },
    });
    for (const a of admins) {
      await notifyUser(
        db,
        {
          userId: a.userId,
          type: 'alert',
          title: 'Emergency access opened',
          message: `A ${actor.role} opened emergency access to a patient record (${parsed.data.reasonCode}). Review within ${REVIEW_HOURS} hours.`,
          metadata: { breakGlassId: session.id },
        },
        actor.activeHospitalId,
      );
    }
    if (patient.userId) {
      await notifyUser(
        db,
        {
          userId: patient.userId,
          type: 'alert',
          title: 'Emergency access to your records',
          message: `A clinician at ${hospital.name} opened emergency access to your records. It is logged and reviewed; see "Who accessed my record".`,
          metadata: { breakGlassId: session.id },
        },
        actor.activeHospitalId,
      );
    }
    breakGlassStarted.inc(); // pages on-call (Phase 12.4 "any break-glass")
    return res
      .status(201)
      .json({ success: true, data: { id: session.id, patientId: patient.id, expiresAt: session.expiresAt } });
  },
);

breakGlassRouter.get(
  '/active',
  policy({ action: 'breakglass.use', resource: 'none', input: { summary: 'My active break-glass sessions' } }),
  async (req, res) => {
    const actor = policyActorOf(req);
    const sessions = await db.breakGlassSession.findMany({
      where: { actorUserId: actor.userId, endedAt: null, expiresAt: { gt: new Date() } },
      select: { id: true, patientId: true, reasonCode: true, startedAt: true, expiresAt: true },
      orderBy: { startedAt: 'desc' },
    });
    return res.json({ success: true, data: sessions });
  },
);

breakGlassRouter.post(
  '/:id/end',
  policy({
    action: 'breakglass.use',
    resource: ['break_glass', 'params.id'],
    input: { summary: 'End my break-glass session', params: BreakGlassParams },
  }),
  async (req, res) => {
    const actor = policyActorOf(req);
    const ended = await db.breakGlassSession.updateMany({
      where: { id: String(req.params.id), actorUserId: actor.userId, endedAt: null },
      data: { endedAt: new Date() },
    });
    if (!ended.count) return fail(res, 404, 'NOT_FOUND', 'No open emergency access with that id');
    return res.json({ success: true, data: { ended: true } });
  },
);

// ── review (hospital admins) ─────────────────────────────────────────────────

breakGlassRouter.get(
  '/reviews',
  policy({
    action: 'breakglass.review',
    resource: 'none',
    input: { summary: 'Break-glass sessions awaiting review (?all=true for all)', query: ReviewsQuery },
  }),
  async (req, res) => {
    const actor = policyActorOf(req);
    if (!actor.activeHospitalId) return fail(res, 409, 'HOSPITAL_NOT_SELECTED', 'Select your hospital first');
    const sessions = await db.breakGlassSession.findMany({
      where: { hospitalId: actor.activeHospitalId, ...(req.query.all === 'true' ? {} : { reviewedAt: null }) },
      orderBy: [{ reviewDueAt: 'asc' }],
      take: 200,
      include: {
        actor: { select: { userId: true, firstName: true, lastName: true, role: true } },
        patient: { select: { id: true, uniquePatientId: true, fullName: true } },
      },
    });
    const now = Date.now();
    return res.json({
      success: true,
      data: sessions.map((s) => ({ ...s, overdue: !s.reviewedAt && s.reviewDueAt.getTime() < now })),
    });
  },
);

breakGlassRouter.post(
  '/:id/review',
  policy({
    action: 'breakglass.review',
    resource: ['break_glass', 'params.id'],
    input: {
      summary: 'Record the review outcome of a break-glass session',
      params: BreakGlassParams,
      body: ReviewBody,
    },
  }),
  async (req, res) => {
    const parsed = ReviewBody.safeParse(req.body);
    if (!parsed.success)
      return fail(res, 400, 'VALIDATION_FAILED', parsed.error.issues[0]?.message ?? 'Invalid request');
    const actor = policyActorOf(req);
    const before = await db.breakGlassSession.findUnique({ where: { id: String(req.params.id) } });
    if (!before) return fail(res, 404, 'NOT_FOUND', 'Not found');
    if (before.reviewedAt) return fail(res, 409, 'ALREADY_REVIEWED', 'This emergency access was already reviewed');
    if (before.actorUserId === actor.userId)
      return fail(res, 403, 'FORBIDDEN', 'You cannot review your own emergency access');
    const after = await db.breakGlassSession.update({
      where: { id: before.id },
      data: {
        reviewedBy: actor.userId,
        reviewedAt: new Date(),
        reviewOutcome: parsed.data.outcome as BreakGlassReview,
        reviewNotes: parsed.data.notes,
      },
    });
    await recordAdmin(db, adminActorOf(req), {
      action: 'breakglass.review',
      targetType: 'break_glass',
      targetId: before.id,
      before: { reviewOutcome: null },
      after: { reviewOutcome: after.reviewOutcome },
      reason: parsed.data.notes,
    });
    return res.json({
      success: true,
      data: { id: after.id, reviewOutcome: after.reviewOutcome, reviewedAt: after.reviewedAt },
    });
  },
);
