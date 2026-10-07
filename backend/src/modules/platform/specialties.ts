// /api/v1/platform/specialties — the controlled specialty → workspace map (brief §7.0.1).
// Seeded with the brief's rules; platform administrators edit it (fresh step-up, admin audit).
// Specialties doctors use that are not in the map fail closed to GENERAL and are listed here
// with the workspace the brief's rule would suggest.
import { z } from 'zod';
import type { Workspace } from '@prisma/client';
import { workspaceForSpecialty } from '@medivault/clinical-core/workspace';
import { platformRouter } from './routes.ts';
import { Iso, route } from '../../platform/http/route.ts';
import { AppError, conflict, notFound } from '../../platform/http/errors.ts';
import { adminActorOf, recordAdmin } from '../../platform/audit/admin.ts';
import { specialtyKey } from '../../platform/authz/workspace.ts';

const WORKSPACES = ['GENERAL', 'NUTRITION', 'DERMATOLOGY', 'DENTISTRY', 'PSYCHOLOGY', 'PHYSIOTHERAPY'] as const;
const Mapping = z.object({
  id: z.string(),
  specialty: z.string(),
  workspace: z.enum(WORKSPACES),
  seeded: z.boolean(),
  doctors: z.number().int(),
  updatedAt: Iso,
  version: z.number().int(),
});
const Unmapped = z.object({
  specialty: z.string(),
  doctors: z.number().int(),
  /** What the brief's rule would map it to (a suggestion; the administrator decides). */
  suggested: z.enum(WORKSPACES),
});
const MapOut = z.object({ mappings: z.array(Mapping), unmapped: z.array(Unmapped) });

const stepUp = (fresh: boolean | undefined) => {
  if (!fresh) throw new AppError(403, 'STEP_UP_REQUIRED', 'Confirm your identity to change the workspace map');
};

route(platformRouter, {
  method: 'GET',
  path: '/specialties',
  summary: 'The specialty → workspace map with the doctors using each, and specialties in use that are not mapped',
  action: 'platform.read',
  resource: 'none',
  response: MapOut,
  handler: async ({ db }) => {
    const [rows, used] = await Promise.all([
      db.specialtyWorkspaceMap.findMany({
        orderBy: [{ workspace: 'asc' }, { specialty: 'asc' }],
        select: {
          id: true,
          specialty: true,
          specialtyKey: true,
          workspace: true,
          seeded: true,
          updatedAt: true,
          version: true,
        },
      }),
      db.$queryRaw<Array<{ key: string; specialty: string; n: number }>>`
        SELECT lower(btrim("specialization")) AS key, min(btrim("specialization")) AS specialty, count(*)::int AS n
        FROM "doctors" WHERE "deletedAt" IS NULL AND btrim(coalesce("specialization", '')) <> ''
        GROUP BY 1`,
    ]);
    const counts = new Map(used.map((u) => [u.key, u.n]));
    const known = new Set(rows.map((r) => r.specialtyKey));
    return {
      mappings: rows.map(({ specialtyKey: k, ...r }) => ({ ...r, doctors: counts.get(k) ?? 0 })),
      unmapped: used
        .filter((u) => !known.has(u.key))
        .sort((a, b) => b.n - a.n || a.specialty.localeCompare(b.specialty))
        .map((u) => ({ specialty: u.specialty, doctors: u.n, suggested: workspaceForSpecialty(u.specialty) })),
    };
  },
});

route(platformRouter, {
  method: 'POST',
  path: '/specialties',
  summary: 'Add a specialty to the controlled list with its workspace (fresh step-up; audited)',
  action: 'platform.tenants',
  resource: 'none',
  body: z.strictObject({ specialty: z.string().trim().min(2).max(200), workspace: z.enum(WORKSPACES) }),
  response: Mapping,
  handler: async ({ db, actor, req, body }) => {
    stepUp(actor?.stepUpFresh);
    const key = specialtyKey(body.specialty);
    if (await db.specialtyWorkspaceMap.count({ where: { specialtyKey: key } }))
      throw conflict('SPECIALTY_EXISTS', 'This specialty is already mapped — change its workspace instead');
    const row = await db.specialtyWorkspaceMap.create({
      data: {
        specialty: body.specialty,
        specialtyKey: key,
        workspace: body.workspace as Workspace,
        updatedBy: actor?.userId as string,
      },
      select: { id: true, specialty: true, workspace: true, seeded: true, updatedAt: true, version: true },
    });
    // The controlled list doctors choose from (reference data).
    await db.specialization.upsert({
      where: { name: body.specialty },
      update: { isActive: true },
      create: { name: body.specialty },
    });
    await recordAdmin(db, adminActorOf(req), {
      action: 'specialty.map',
      targetType: 'specialty',
      targetId: row.id,
      after: { specialty: row.specialty, workspace: row.workspace },
    });
    const n = await db.doctor.count({
      where: { specialization: { equals: body.specialty.trim(), mode: 'insensitive' } },
    });
    return { ...row, doctors: n };
  },
});

route(platformRouter, {
  method: 'PUT',
  path: '/specialties/:id',
  summary: 'Change the workspace a specialty opens (fresh step-up; audited; affects that specialty’s doctors at once)',
  action: 'platform.tenants',
  resource: 'none',
  params: z.strictObject({ id: z.uuid() }),
  body: z.strictObject({
    version: z.number().int().min(1),
    workspace: z.enum(WORKSPACES),
    reason: z.string().trim().min(5).max(500),
  }),
  response: Mapping,
  handler: async ({ db, actor, req, params, body }) => {
    stepUp(actor?.stepUpFresh);
    const before = await db.specialtyWorkspaceMap.findUnique({ where: { id: params.id } });
    if (!before) throw notFound('Specialty');
    const { count } = await db.specialtyWorkspaceMap.updateMany({
      where: { id: params.id, version: body.version },
      data: { workspace: body.workspace as Workspace, updatedBy: actor?.userId as string, version: { increment: 1 } },
    });
    if (!count) throw conflict('STALE_VERSION', 'This mapping changed elsewhere. Reload and try again.');
    const row = await db.specialtyWorkspaceMap.findUniqueOrThrow({
      where: { id: params.id },
      select: { id: true, specialty: true, workspace: true, seeded: true, updatedAt: true, version: true },
    });
    await recordAdmin(db, adminActorOf(req), {
      action: 'specialty.remap',
      targetType: 'specialty',
      targetId: row.id,
      before: { workspace: before.workspace },
      after: { specialty: row.specialty, workspace: row.workspace },
      reason: body.reason,
    });
    const n = await db.doctor.count({ where: { specialization: { equals: row.specialty, mode: 'insensitive' } } });
    return { ...row, doctors: n };
  },
});
