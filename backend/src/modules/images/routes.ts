// /api/v1/clinical-images — clinical photographs (brief §7.2 › Photography, Phase 6.3).
// Taken by the appointment's doctor (CLINICAL_PHOTOS consent or break-glass for that
// patient); stored encrypted with a 512 px thumbnail, every metadata block (EXIF/GPS)
// stripped. Patients see the photographs marked "show to patient" (the default media
// consent flag); teaching/publication use needs a separate consent (not implemented).
// Encounters arrive in Phase 7: until then a photograph belongs to an appointment.
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { guardedRouter } from '../../platform/http/policy.ts';
import { cursorArgs, Id, Iso, page, route } from '../../platform/http/route.ts';
import { badRequest, conflict, notFound } from '../../platform/http/errors.ts';
import { MAX_UPLOAD_BYTES, sendFile, storeUpload } from '../../platform/files/store.ts';

export const imagesRouter = guardedRouter('backend/src/modules/images/routes.ts');

const LATERALITY = ['LEFT', 'RIGHT', 'BILATERAL', 'MIDLINE', 'NOT_APPLICABLE'] as const;
const IMAGE_TYPES = ['OVERVIEW', 'REGIONAL', 'CLOSE_UP', 'DERMOSCOPY'] as const;

const Image = z.object({
  id: z.string(),
  patientId: z.string(),
  appointmentId: z.string().nullable(),
  region: z.string(),
  laterality: z.enum(LATERALITY),
  imageType: z.enum(IMAGE_TYPES),
  sequence: z.number().int(),
  lesionId: z.string().nullable(),
  capturedAt: Iso,
  showToPatient: z.boolean(),
  notes: z.string().nullable(),
  createdAt: Iso,
});
const select = {
  id: true,
  patientId: true,
  appointmentId: true,
  region: true,
  laterality: true,
  imageType: true,
  sequence: true,
  lesionId: true,
  capturedAt: true,
  showToPatient: true,
  notes: true,
  createdAt: true,
} as const satisfies Prisma.ClinicalImageSelect;

/** Multipart fields arrive as text. */
const Flag = z.enum(['true', 'false']).transform((v) => v === 'true');

route(imagesRouter, {
  method: 'POST',
  path: '/appointments/:appointmentId',
  summary: 'Upload a clinical photograph for an appointment (its doctor; CLINICAL_PHOTOS consent)',
  action: 'photos.write',
  resource: ['appointment', 'params.appointmentId'],
  params: z.strictObject({ appointmentId: Id }),
  upload: { field: 'file', maxBytes: MAX_UPLOAD_BYTES },
  rateLimit: 'upload',
  body: z.strictObject({
    region: z.string().trim().min(2).max(100),
    laterality: z.enum(LATERALITY),
    imageType: z.enum(IMAGE_TYPES),
    sequence: z.coerce.number().int().min(1).max(999).default(1),
    lesionId: z.string().trim().min(1).max(64).optional(),
    capturedAt: z.iso.datetime({ offset: true }).optional(),
    showToPatient: Flag.default(true),
    notes: z.string().trim().max(1000).optional(),
  }),
  response: Image,
  handler: async ({ db, actor, params, body, file, resource }) => {
    if (!file) throw badRequest('Attach the photograph as the "file" field');
    if (resource?.extra === 'cancelled') throw conflict('APPOINTMENT_CANCELLED', 'The appointment was cancelled');
    const capturedAt = body.capturedAt ? new Date(body.capturedAt) : new Date();
    if (capturedAt.getTime() > Date.now() + 5 * 60_000) throw badRequest('capturedAt is in the future');
    const patientId = resource?.patientId as string;
    const hospitalId = resource?.hospitalId as string;
    const stored = await storeUpload(db, {
      data: file.buffer,
      filename: file.originalname,
      patientId,
      hospitalId,
      createdBy: actor?.userId as string,
      accept: 'image',
    });
    return db.clinicalImage.create({
      data: {
        patientId,
        hospitalId,
        appointmentId: params.appointmentId,
        fileId: stored.file.id,
        thumbnailFileId: stored.thumbnail?.id as string,
        region: body.region,
        laterality: body.laterality,
        imageType: body.imageType,
        sequence: body.sequence,
        lesionId: body.lesionId ?? null,
        capturedAt,
        photographerUserId: actor?.userId as string,
        showToPatient: body.showToPatient,
        notes: body.notes ?? null,
      },
      select,
    });
  },
});

route(imagesRouter, {
  method: 'GET',
  path: '/patient/:patientId',
  summary: 'A patient’s clinical photographs, newest first (patients: those shown to them)',
  action: 'photos.read',
  resource: ['patient', 'params.patientId'],
  params: z.strictObject({ patientId: Id }),
  query: z.strictObject({ lesionId: z.string().trim().min(1).max(64).optional() }),
  paginated: true,
  response: z.array(Image),
  handler: async ({ db, actor, resource, query, page: p }) => {
    const rows = await db.clinicalImage.findMany({
      where: {
        patientId: resource?.patientId as string,
        deletedAt: null,
        ...(actor?.role === 'patient' && { showToPatient: true }),
        ...(query.lesionId && { lesionId: query.lesionId }),
      },
      orderBy: [{ capturedAt: 'desc' }, { id: 'desc' }],
      select,
      ...cursorArgs(p),
    });
    return page(rows, p.take);
  },
});

route(imagesRouter, {
  method: 'GET',
  path: '/:id/file',
  summary: 'The photograph or its 512 px thumbnail (decrypted; access-audited as DOWNLOAD)',
  action: 'photos.read',
  resource: ['clinical_image', 'params.id'],
  params: z.strictObject({ id: z.uuid() }),
  query: z.strictObject({ variant: z.enum(['original', 'thumbnail']).default('original') }),
  audit: 'DOWNLOAD',
  raw: true,
  response: z.unknown(),
  handler: async ({ db, res, actor, resource, params, query }) => {
    // Patients only see photographs marked for them (resource.extra = showToPatient).
    if (actor?.role === 'patient' && resource?.extra !== 'true') throw notFound('Photograph');
    const img = await db.clinicalImage.findFirst({
      where: { id: params.id, deletedAt: null },
      select: { fileId: true, thumbnailFileId: true },
    });
    if (!img) throw notFound('Photograph');
    await sendFile(res, db, query.variant === 'thumbnail' ? img.thumbnailFileId : img.fileId, {
      disposition: 'inline',
    });
  },
});
