// /api/v1/clinical-images — clinical photographs (brief §7.2 › Photography, Phase 6.3).
// Taken by the appointment's doctor (CLINICAL_PHOTOS consent or break-glass for that
// patient); stored encrypted with a 512 px thumbnail, every metadata block (EXIF/GPS)
// stripped. Patients see the photographs marked "show to patient" (the default media
// consent flag); teaching/publication use needs a separate consent (not implemented).
// A photograph belongs to an appointment and, when taken in an encounter, to that encounter;
// a dermatology photograph names its lesion (Phase 10d). Photographs of regions that need it
// (genital) are refused without explicit media consent, which is recorded with its time.
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { guardedRouter } from '../../platform/http/policy.ts';
import { cursorArgs, Id, Iso, IsoOpt, page, route } from '../../platform/http/route.ts';
import { badRequest, conflict, notFound } from '../../platform/http/errors.ts';
import { MAX_UPLOAD_BYTES, sendFile, storeUpload } from '../../platform/files/store.ts';
import { MEDIA_CONSENT_REGIONS } from '@medivault/clinical-core/diagrams';
import { isFdi } from '@medivault/clinical-core/dental';

export const imagesRouter = guardedRouter('backend/src/modules/images/routes.ts');

const LATERALITY = ['LEFT', 'RIGHT', 'BILATERAL', 'MIDLINE', 'NOT_APPLICABLE'] as const;
const IMAGE_TYPES = ['OVERVIEW', 'REGIONAL', 'CLOSE_UP', 'DERMOSCOPY', 'INTRAORAL', 'RADIOGRAPH'] as const;

const Image = z.object({
  id: z.string(),
  patientId: z.string(),
  appointmentId: z.string().nullable(),
  region: z.string(),
  laterality: z.enum(LATERALITY),
  imageType: z.enum(IMAGE_TYPES),
  sequence: z.number().int(),
  lesionId: z.string().nullable(),
  encounterId: z.string().nullable(),
  toothFdi: z.number().int().nullable(),
  capturedAt: Iso,
  showToPatient: z.boolean(),
  mediaConsentAt: IsoOpt,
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
  encounterId: true,
  toothFdi: true,
  capturedAt: true,
  showToPatient: true,
  mediaConsentAt: true,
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
    lesionId: z.uuid().optional(),
    encounterId: z.uuid().optional(),
    /** The tooth photographed or radiographed (FDI). */
    toothFdi: z.coerce
      .number()
      .int()
      .refine((t) => isFdi(t), 'Not a tooth number (FDI)')
      .optional(),
    capturedAt: z.iso.datetime({ offset: true }).optional(),
    showToPatient: Flag.default(true),
    /** Explicit media consent, required for regions such as the genital region. */
    mediaConsent: Flag.optional(),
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
    if (body.encounterId) {
      const e = await db.encounter.findUnique({
        where: { id: body.encounterId },
        select: { appointmentId: true, status: true },
      });
      if (!e || e.appointmentId !== params.appointmentId) throw notFound('Encounter');
    }
    const lesion = body.lesionId
      ? await db.dermLesion.findFirst({
          where: { id: body.lesionId, patientId, hospitalId },
          select: { region: true, status: true },
        })
      : null;
    if (body.lesionId && !lesion) throw notFound('Lesion');
    const needsConsent =
      MEDIA_CONSENT_REGIONS.includes(body.region) ||
      /genital/i.test(body.region) ||
      (!!lesion && MEDIA_CONSENT_REGIONS.includes(lesion.region));
    if (needsConsent && body.mediaConsent !== true)
      throw conflict(
        'MEDIA_CONSENT_REQUIRED',
        'Photographs of this region need the patient’s explicit media consent — confirm it before uploading',
      );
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
        encounterId: body.encounterId ?? null,
        toothFdi: body.toothFdi ?? null,
        capturedAt,
        photographerUserId: actor?.userId as string,
        showToPatient: body.showToPatient,
        mediaConsentAt: body.mediaConsent === true ? new Date() : null,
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
  query: z.strictObject({ lesionId: z.uuid().optional(), toothFdi: z.coerce.number().int().optional() }),
  paginated: true,
  response: z.array(Image),
  handler: async ({ db, actor, resource, query, page: p }) => {
    const rows = await db.clinicalImage.findMany({
      where: {
        patientId: resource?.patientId as string,
        deletedAt: null,
        ...(actor?.role === 'patient' && { showToPatient: true }),
        ...(query.lesionId && { lesionId: query.lesionId }),
        ...(query.toothFdi !== undefined && { toothFdi: query.toothFdi }),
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
