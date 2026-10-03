// /api/v1/notifications — the signed-in user's in-app notifications (any role).
// Notifications are addressed by User.id only (B-50) and created by the outbox.
import { z } from 'zod';
import { guardedRouter } from '../../platform/http/policy.ts';
import { cursorArgs, Id, Iso, page, route } from '../../platform/http/route.ts';
import { notFound } from '../../platform/http/errors.ts';

export const notificationsRouter = guardedRouter('backend/src/modules/notifications/routes.ts');

const Notification = z.object({
  id: z.string(),
  type: z.string(),
  title: z.string(),
  message: z.string(),
  read: z.boolean(),
  createdAt: Iso,
});
const select = { id: true, type: true, title: true, message: true, read: true, createdAt: true } as const;

route(notificationsRouter, {
  method: 'GET',
  path: '/',
  summary: 'My notifications, newest first',
  action: 'account.self',
  resource: 'none',
  paginated: true,
  query: z.strictObject({ unread: z.enum(['true', 'false']).optional() }),
  response: z.array(Notification),
  handler: async ({ db, actor, query, page: p }) => {
    const rows = await db.notification.findMany({
      where: { userId: actor?.userId as string, ...(query.unread === 'true' && { read: false }) },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select,
      ...cursorArgs(p),
    });
    return page(rows, p.take);
  },
});

route(notificationsRouter, {
  method: 'POST',
  path: '/read-all',
  summary: 'Mark all my notifications read',
  action: 'account.self',
  resource: 'none',
  status: 200,
  response: z.object({ updated: z.number().int() }),
  handler: async ({ db, actor }) => {
    const { count } = await db.notification.updateMany({
      where: { userId: actor?.userId as string, read: false },
      data: { read: true },
    });
    return { updated: count };
  },
});

route(notificationsRouter, {
  method: 'POST',
  path: '/:id/read',
  summary: 'Mark one of my notifications read',
  action: 'account.self',
  resource: 'none',
  params: z.strictObject({ id: Id }),
  status: 200,
  response: Notification,
  handler: async ({ db, actor, params }) => {
    const { count } = await db.notification.updateMany({
      where: { id: params.id, userId: actor?.userId as string },
      data: { read: true },
    });
    if (!count) throw notFound('Notification');
    return db.notification.findUniqueOrThrow({ where: { id: params.id }, select });
  },
});
