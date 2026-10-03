// /api/v1/announcements — platform announcements. Platform administrators see and
// create all of them; everyone else sees those addressed to their role once their
// scheduled time has passed (status is derived from scheduledAt, not a job).
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { guardedRouter } from '../../platform/http/policy.ts';
import { cursorArgs, Iso, IsoOpt, page, route } from '../../platform/http/route.ts';
import { adminActorOf, recordAdmin } from '../../platform/audit/admin.ts';
import { badRequest } from '../../platform/http/errors.ts';

export const announcementsRouter = guardedRouter('backend/src/modules/announcements/routes.ts');

export const TARGETS = ['all', 'hospitals', 'doctors', 'individual_doctors', 'patients'] as const;
const PLATFORM = new Set(['platform_admin', 'super_admin']);

/** The audiences a role belongs to. */
function audiencesOf(role: string, hasHospital: boolean): string[] {
  if (role === 'patient') return ['all', 'patients'];
  if (role === 'doctor') return ['all', 'doctors', ...(hasHospital ? ['hospitals'] : ['individual_doctors'])];
  return ['all', 'hospitals'];
}

const Announcement = z.object({
  id: z.string(),
  title: z.string(),
  message: z.string(),
  targets: z.array(z.string()),
  scheduledAt: IsoOpt,
  publishedAt: Iso,
  status: z.enum(['scheduled', 'published']),
  createdAt: Iso,
});

type Row = { id: string; title: string; message: string; targets: unknown; scheduledAt: Date | null; createdAt: Date };
const select = { id: true, title: true, message: true, targets: true, scheduledAt: true, createdAt: true } as const;
const view = (r: Row) => {
  const publishedAt = r.scheduledAt ?? r.createdAt;
  return {
    ...r,
    targets: Array.isArray(r.targets) ? (r.targets as string[]) : ['all'],
    publishedAt,
    status: publishedAt > new Date() ? ('scheduled' as const) : ('published' as const),
  };
};

route(announcementsRouter, {
  method: 'GET',
  path: '/',
  summary: 'Announcements for the signed-in user (all of them for platform administrators)',
  action: 'account.self',
  resource: 'none',
  paginated: true,
  response: z.array(Announcement),
  handler: async ({ db, actor, page: p }) => {
    const role = actor?.role ?? '';
    const where: Prisma.AnnouncementWhereInput = { deletedAt: null };
    if (!PLATFORM.has(role)) {
      const audiences = audiencesOf(role, !!actor?.memberships.length);
      where.AND = [
        { OR: [{ scheduledAt: null }, { scheduledAt: { lte: new Date() } }] },
        { OR: audiences.map((a) => ({ targets: { array_contains: [a] } })) },
      ];
    }
    const rows = await db.announcement.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select,
      ...cursorArgs(p),
    });
    return page(rows.map(view), p.take);
  },
});

route(announcementsRouter, {
  method: 'POST',
  path: '/',
  summary: 'Publish (or schedule) an announcement',
  action: 'platform.tenants',
  resource: 'none',
  idempotent: true,
  body: z.strictObject({
    title: z.string().trim().min(3).max(200),
    message: z.string().trim().min(3).max(1000),
    targets: z.array(z.enum(TARGETS)).min(1).max(TARGETS.length),
    scheduledAt: z.iso.datetime({ offset: true }).nullable().optional(),
  }),
  response: Announcement,
  handler: async ({ db, req, actor, body }) => {
    const scheduledAt = body.scheduledAt ? new Date(body.scheduledAt) : null;
    if (scheduledAt && scheduledAt.getTime() > Date.now() + 366 * 86_400_000)
      throw badRequest('Schedule at most a year ahead');
    const future = !!scheduledAt && scheduledAt > new Date();
    const row = await db.announcement.create({
      data: {
        title: body.title,
        message: body.message,
        targets: [...new Set(body.targets)],
        scheduledAt: future ? scheduledAt : null,
        sentAt: future ? null : new Date(),
        status: future ? 'scheduled' : 'sent',
        createdBy: actor?.userId as string,
      },
      select,
    });
    await recordAdmin(db, adminActorOf(req), {
      action: 'announcement.create',
      targetType: 'announcement',
      targetId: row.id,
      after: { title: row.title, targets: row.targets },
    });
    return view(row);
  },
});
