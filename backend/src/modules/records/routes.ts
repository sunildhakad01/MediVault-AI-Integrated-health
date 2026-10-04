// /api/v1/records — the patient's documents (clinical_documents, encrypted in the
// file store: platform/files). The patient uploads to and lists their own vault;
// clinicians list and open a patient's documents with DOCUMENTS consent or
// break-glass. Every file download is access-audited as DOWNLOAD.
// Documents stored before Phase 6 (medical_records) that were not re-linked into the
// store are listed separately and flagged as being migrated (Phase 6.1).
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { guardedRouter } from '../../platform/http/policy.ts';
import { cursorArgs, DateOnly, Id, Iso, page, route } from '../../platform/http/route.ts';
import { badRequest } from '../../platform/http/errors.ts';
import { MAX_UPLOAD_BYTES, sendFile, storeUpload } from '../../platform/files/store.ts';

export const recordsRouter = guardedRouter('backend/src/modules/records/routes.ts');

const CATEGORIES = ['report', 'prescription', 'scan', 'insurance', 'other'] as const;
const SOURCES = ['PATIENT_UPLOAD', 'CLINICIAN_UPLOAD', 'LAB_REPORT', 'GENERATED'] as const;

const Document = z.object({
  id: z.string(),
  title: z.string(),
  category: z.enum(CATEGORIES),
  source: z.enum(SOURCES),
  mimeType: z.string(),
  sizeBytes: z.number().int(),
  documentDate: z.string().nullable(),
  createdAt: Iso,
});
const select = {
  id: true,
  title: true,
  category: true,
  source: true,
  documentDate: true,
  createdAt: true,
  file: { select: { mimeType: true, sizeBytes: true } },
} as const satisfies Prisma.ClinicalDocumentSelect;
const view = ({ file, documentDate, ...d }: Prisma.ClinicalDocumentGetPayload<{ select: typeof select }>) => ({
  ...d,
  mimeType: file.mimeType,
  sizeBytes: Number(file.sizeBytes),
  documentDate: documentDate ? documentDate.toISOString().slice(0, 10) : null,
});

const listFor = async (db: Prisma.TransactionClient, patientId: string, p: { take: number; cursor: string | null }) => {
  const rows = await db.clinicalDocument.findMany({
    where: { patientId, deletedAt: null },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select,
    ...cursorArgs(p),
  });
  return page(rows.map(view), p.take);
};

route(recordsRouter, {
  method: 'GET',
  path: '/',
  summary: 'My documents',
  action: 'self.read',
  resource: 'self',
  paginated: true,
  response: z.array(Document),
  handler: ({ db, actor, page: p }) => listFor(db, actor?.patientId as string, p),
});

route(recordsRouter, {
  method: 'POST',
  path: '/',
  summary: 'Upload a document to my vault (PDF or photo; virus-scanned, encrypted, metadata stripped)',
  action: 'self.write',
  resource: 'self',
  upload: { field: 'file', maxBytes: MAX_UPLOAD_BYTES },
  rateLimit: 'upload',
  body: z.strictObject({
    title: z.string().trim().min(1).max(200).optional(),
    category: z.enum(CATEGORIES).default('other'),
    documentDate: DateOnly.optional(),
  }),
  response: Document,
  handler: async ({ db, actor, body, file }) => {
    if (!file) throw badRequest('Attach the document as the "file" field');
    const patientId = actor?.patientId as string;
    const stored = await storeUpload(db, {
      data: file.buffer,
      filename: file.originalname,
      patientId,
      hospitalId: null,
      createdBy: actor?.userId as string,
      accept: 'document',
    });
    const doc = await db.clinicalDocument.create({
      data: {
        patientId,
        fileId: stored.file.id,
        source: 'PATIENT_UPLOAD',
        category: body.category,
        title: body.title ?? file.originalname.slice(0, 200),
        ...(body.documentDate && { documentDate: new Date(`${body.documentDate}T00:00:00Z`) }),
        createdBy: actor?.userId as string,
      },
      select,
    });
    return view(doc);
  },
});

route(recordsRouter, {
  method: 'GET',
  path: '/legacy',
  summary: 'My documents from before the encrypted store (listed; the files are being migrated)',
  action: 'self.read',
  resource: 'self',
  response: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      category: z.enum(CATEGORIES),
      createdAt: Iso,
      legacyDocumentUnavailable: z.literal(true),
    }),
  ),
  handler: async ({ db, actor }) => {
    const rows = await db.medicalRecord.findMany({
      where: { patientId: actor?.patientId as string, deletedAt: null, migratedDocumentId: null },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { id: true, title: true, category: true, createdAt: true },
      take: 200,
    });
    return rows.map((r) => ({ ...r, legacyDocumentUnavailable: true as const }));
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
  response: z.array(Document),
  handler: ({ db, resource, page: p }) => listFor(db, resource?.patientId as string, p),
});

route(recordsRouter, {
  method: 'GET',
  path: '/:id/file',
  summary: 'Download a document (decrypted; access-audited as DOWNLOAD)',
  action: 'documents.read',
  resource: ['clinical_document', 'params.id'],
  params: z.strictObject({ id: z.uuid() }),
  audit: 'DOWNLOAD',
  raw: true,
  response: z.unknown(),
  handler: async ({ db, res, params }) => {
    const doc = await db.clinicalDocument.findFirstOrThrow({
      where: { id: params.id, deletedAt: null },
      select: { fileId: true },
    });
    await sendFile(res, db, doc.fileId);
  },
});
