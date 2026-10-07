// /api/v1/platform/hospitals/:id/documents — documents filed with a hospital or independent
// practice application (N-32), for the platform administrators who decide it. Read-only: row
// level security lets platform roles read application documents and their files, nothing else.
import { z } from 'zod';
import { platformRouter } from './routes.ts';
import { Id, route } from '../../platform/http/route.ts';
import { notFound } from '../../platform/http/errors.ts';
import { sendFile } from '../../platform/files/store.ts';
import { DocumentOut, documentSelect, documentView } from '../onboarding/documents.ts';

route(platformRouter, {
  method: 'GET',
  path: '/hospitals/:id/documents',
  summary: 'Documents filed with a hospital or practice application (the practice owner’s credentials included)',
  action: 'platform.read',
  resource: ['hospital', 'params.id'],
  params: z.strictObject({ id: Id }),
  response: z.array(DocumentOut.extend({ owner: z.enum(['HOSPITAL', 'DOCTOR']) })),
  handler: async ({ db, params }) => {
    const rows = await db.applicationDocument.findMany({
      where: { hospitalId: params.id, withdrawnAt: null },
      orderBy: { createdAt: 'asc' },
      select: { ...documentSelect, ownerType: true },
    });
    return rows.map(({ ownerType, ...d }) => ({ ...documentView(d), owner: ownerType as 'HOSPITAL' | 'DOCTOR' }));
  },
});

route(platformRouter, {
  method: 'GET',
  path: '/hospitals/:id/documents/:documentId/file',
  summary: 'One application document (download audited)',
  action: 'platform.read',
  resource: ['hospital', 'params.id'],
  params: z.strictObject({ id: Id, documentId: z.uuid() }),
  audit: 'DOWNLOAD',
  raw: true,
  response: z.unknown(),
  handler: async ({ db, res, params }) => {
    const doc = await db.applicationDocument.findFirst({
      where: { id: params.documentId, hospitalId: params.id },
      select: { fileId: true },
    });
    if (!doc) throw notFound('Document');
    await sendFile(res, db, doc.fileId, { disposition: 'attachment' });
  },
});
