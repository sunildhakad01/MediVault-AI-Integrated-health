// /api/v1/records — the patient's document vault. Listing is the patient's own,
// or a clinician's with DOCUMENTS consent / break-glass. Uploading needs the
// encrypted file store (Phase 6): until then it answers 503, as before (public
// IPFS uploads stay disabled, B-25). The old IPFS "verify" route is gone.
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { guardedRouter } from '../../platform/http/policy.ts';
import { cursorArgs, Id, Iso, page, route } from '../../platform/http/route.ts';
import { AppError } from '../../platform/http/errors.ts';

export const recordsRouter = guardedRouter('backend/src/modules/records/routes.ts');

const CATEGORIES = ['report', 'prescription', 'scan', 'insurance', 'other'] as const;

const Record_ = z.object({
  id: z.string(),
  title: z.string(),
  category: z.enum(CATEGORIES),
  size: z.number().int(),
  mimeType: z.string().nullable(),
  sha256: z.string(),
  createdAt: Iso,
});
const select = {
  id: true,
  title: true,
  category: true,
  size: true,
  mimeType: true,
  sha256: true,
  createdAt: true,
} as const satisfies Prisma.MedicalRecordSelect;

route(recordsRouter, {
  method: 'GET',
  path: '/',
  summary: 'My documents',
  action: 'self.read',
  resource: 'self',
  paginated: true,
  response: z.array(Record_),
  handler: async ({ db, actor, page: p }) => {
    const rows = await db.medicalRecord.findMany({
      where: { patientId: actor?.patientId as string, deletedAt: null },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select,
      ...cursorArgs(p),
    });
    return page(rows, p.take);
  },
});

route(recordsRouter, {
  method: 'POST',
  path: '/',
  summary: 'Upload a document to my vault (needs the encrypted file store)',
  action: 'self.write',
  resource: 'self',
  upload: { field: 'file', maxBytes: 10 * 1024 * 1024 },
  rateLimit: 'upload',
  body: z.strictObject({ title: z.string().trim().max(200).optional(), category: z.enum(CATEGORIES).default('other') }),
  response: Record_,
  handler: async () => {
    throw new AppError(
      503,
      'UPLOAD_UNAVAILABLE',
      'Uploading documents will be available once the encrypted file store is in place.',
    );
  },
});

route(recordsRouter, {
  method: 'GET',
  path: '/patient/:patientId',
  summary: 'A patient’s documents (DOCUMENTS consent, break-glass, or the patient)',
  action: 'documents.read',
  resource: ['patient', 'params.patientId'],
  params: z.strictObject({ patientId: Id }),
  paginated: true,
  response: z.array(Record_),
  handler: async ({ db, resource, page: p }) => {
    const rows = await db.medicalRecord.findMany({
      where: { patientId: resource?.patientId as string, deletedAt: null },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select,
      ...cursorArgs(p),
    });
    return page(rows, p.take);
  },
});
