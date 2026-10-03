// /api/v1/me/access-log — "Who accessed my record" (brief §6 Phase 4.9).
// The patient sees every access to their records by someone else, from
// access_audit (RLS: only rows about this patient), de-duplicated per actor per
// day, with how access was granted (consent / emergency) and refusals.
import { z } from 'zod';
import type { PrismaClient } from '@prisma/client';
import prismaClient from '../../config/prisma.js';
import { guardedRouter, policy, policyActorOf } from '../../platform/http/policy.ts';

const db = prismaClient as unknown as PrismaClient;
export const accessLogRouter = guardedRouter('backend/src/modules/accesslog/routes.ts');

interface Row {
  day: Date;
  actor_user_id: string | null;
  actor_role: string;
  acting_hospital_id: string | null;
  basis: string;
  decision: string;
  accesses: bigint;
  resource_types: string[];
  first_at: Date;
  last_at: Date;
}

const AccessLogQuery = z.strictObject({ days: z.coerce.number().int().min(1).max(365).optional() });

accessLogRouter.get(
  '/access-log',
  policy({
    action: 'self.read',
    resource: 'self',
    input: { summary: 'Who accessed my record (last 1–365 days)', query: AccessLogQuery },
  }),
  async (req, res) => {
    const actor = policyActorOf(req);
    if (!actor.patientId) return res.status(404).json({ success: false, error: 'Patient profile not found' });
    const days = Math.min(Math.max(Number(req.query.days) || 90, 1), 365);
    const since = new Date(Date.now() - days * 86_400_000);
    const rows = await db.$queryRaw<Row[]>`
    SELECT (a."occurredAt" AT TIME ZONE 'Asia/Kolkata')::date AS day,
           a."actorUserId" AS actor_user_id, a."actorRole" AS actor_role, a."actingHospitalId" AS acting_hospital_id,
           a."basis"::text AS basis, a."decision"::text AS decision,
           count(*) AS accesses, array_agg(DISTINCT a."resourceType") AS resource_types,
           min(a."occurredAt") AS first_at, max(a."occurredAt") AS last_at
    FROM access_audit a
    WHERE a."patientId" = ${actor.patientId}
      AND a."occurredAt" >= ${since}
      AND a."actorUserId" IS DISTINCT FROM ${actor.userId}
    GROUP BY 1, 2, 3, 4, 5, 6
    ORDER BY max(a."occurredAt") DESC
    LIMIT 500`;

    const userIds = [...new Set(rows.map((r) => r.actor_user_id).filter((v): v is string => !!v))];
    const hospitalIds = [...new Set(rows.map((r) => r.acting_hospital_id).filter((v): v is string => !!v))];
    const [users, hospitals] = await Promise.all([
      db.user.findMany({
        where: { userId: { in: userIds } },
        select: {
          userId: true,
          firstName: true,
          lastName: true,
          doctor: { select: { fullName: true, specialization: true } },
        },
      }),
      db.hospital.findMany({ where: { id: { in: hospitalIds } }, select: { id: true, name: true } }),
    ]);
    const byUser = new Map(users.map((u) => [u.userId, u]));
    const byHospital = new Map(hospitals.map((h) => [h.id, h.name]));

    return res.json({
      success: true,
      data: rows.map((r) => {
        const u = r.actor_user_id ? byUser.get(r.actor_user_id) : undefined;
        return {
          day: r.day.toISOString().slice(0, 10),
          who: u?.doctor?.fullName ?? ([u?.firstName, u?.lastName].filter(Boolean).join(' ') || 'Unknown user'),
          role: r.actor_role,
          specialization: u?.doctor?.specialization ?? null,
          hospital: r.acting_hospital_id ? (byHospital.get(r.acting_hospital_id) ?? null) : null,
          how:
            r.basis === 'BREAK_GLASS'
              ? 'emergency access'
              : r.basis === 'CONSENT'
                ? 'your consent'
                : 'care relationship',
          refused: r.decision === 'DENY',
          accesses: Number(r.accesses),
          records: r.resource_types,
          firstAt: r.first_at,
          lastAt: r.last_at,
        };
      }),
    });
  },
);
