// /api/v1/doctors/me/onboarding — the clinician's first-login wizard (brief §7.0.1): name,
// qualifications, registration authority and number (required), HPR ID (optional), the hospital
// (from the invitation, not editable), department, specialty from the controlled list (which
// decides the workspace) and optional subspecialty, years of practice, languages, consultation
// modes, fee, the signature image (file store) and a short profile, plus the documents the
// hospital checks (N-32). Submitting sends it to the hospital admin, who verifies before the
// account can do clinical work. The registered profession is set by the hospital (or derived from
// the qualification for an independent practice) and verified with the rest — never self-chosen.
import { z } from 'zod';
import type { Prisma, PrismaClient } from '@prisma/client';
import { professionWorkspaceProblem, WORKSPACE_LABELS } from '@medivault/clinical-core/workspace';
import { doctorsRouter } from './routes.ts';
import { IsoOpt, route } from '../../platform/http/route.ts';
import { AppError, badRequest, conflict, notFound } from '../../platform/http/errors.ts';
import { MAX_UPLOAD_BYTES, sendFile, storeUpload } from '../../platform/files/store.ts';
import { notifyUser } from '../../platform/outbox/outbox.ts';
import { resolveWorkspace } from '../../platform/authz/workspace.ts';
import {
  DOCTOR_DOCUMENT_KINDS,
  DocumentOut,
  documentSelect,
  documentView,
  uploadDocument,
} from '../onboarding/documents.ts';

type Db = PrismaClient | Prisma.TransactionClient;
const EDITABLE = ['pending_hospital', 'pending_admin', 'rejected'] as const;
const MODES = ['IN_PERSON', 'TELE'] as const;
const WORKSPACES = ['GENERAL', 'NUTRITION', 'DERMATOLOGY', 'DENTISTRY', 'PSYCHOLOGY', 'PHYSIOTHERAPY'] as const;

const onboardingSelect = {
  id: true,
  version: true,
  status: true,
  rejectionReason: true,
  onboardingSubmittedAt: true,
  fullName: true,
  professionType: true,
  degree: true,
  medicalCouncil: true,
  medicalCouncilRegNo: true,
  hprId: true,
  hospitalId: true,
  hospital: { select: { name: true, kind: true } },
  department: true,
  specialization: true,
  subspecialty: true,
  experienceYears: true,
  languagesSpoken: true,
  consultationModes: true,
  consultationFeePaise: true,
  bio: true,
  signatureFileId: true,
  digitalSignatureUrl: true,
  applicationDocuments: { where: { withdrawnAt: null }, orderBy: { createdAt: 'asc' }, select: documentSelect },
} as const satisfies Prisma.DoctorSelect;
type Row = Prisma.DoctorGetPayload<{ select: typeof onboardingSelect }>;

export const OnboardingProfile = z.object({
  fullName: z.string(),
  professionType: z.string().nullable(),
  degree: z.string().nullable(),
  medicalCouncil: z.string().nullable(),
  medicalCouncilRegNo: z.string().nullable(),
  hprId: z.string().nullable(),
  department: z.string().nullable(),
  specialization: z.string().nullable(),
  subspecialty: z.string().nullable(),
  experienceYears: z.number().int(),
  languagesSpoken: z.array(z.string()),
  consultationModes: z.array(z.string()),
  consultationFeePaise: z.number().int(),
  bio: z.string().nullable(),
});
const WorkspaceOut = z.object({
  workspace: z.enum(WORKSPACES),
  label: z.string(),
  /** False when the specialty is not in the controlled map (GENERAL, fail closed). */
  mapped: z.boolean(),
  /** Why this profession cannot work in that workspace (verification is blocked), or null. */
  problem: z.string().nullable(),
});
const OnboardingOut = z.object({
  id: z.string(),
  version: z.number().int(),
  status: z.string(),
  rejectionReason: z.string().nullable(),
  submittedAt: IsoOpt,
  editable: z.boolean(),
  hospital: z.object({ id: z.string(), name: z.string(), independent: z.boolean() }).nullable(),
  profile: OnboardingProfile,
  workspace: WorkspaceOut,
  hasSignature: z.boolean(),
  documents: z.array(DocumentOut),
  specialties: z.array(z.string()),
  departments: z.array(z.string()),
  /** What still stops submission (empty when it can be submitted). */
  missing: z.array(z.string()),
});

export async function workspaceOf(db: Db, d: { specialization: string | null; professionType: string | null }) {
  const { workspace, mapped } = await resolveWorkspace(db, d.specialization);
  return {
    workspace,
    label: WORKSPACE_LABELS[workspace],
    mapped,
    problem: professionWorkspaceProblem(workspace, d.professionType),
  };
}

export const profileOf = (d: Row | Prisma.DoctorGetPayload<{ select: typeof onboardingSelect }>) => ({
  fullName: d.fullName,
  professionType: d.professionType,
  degree: d.degree,
  medicalCouncil: d.medicalCouncil,
  medicalCouncilRegNo: d.medicalCouncilRegNo,
  hprId: d.hprId,
  department: d.department,
  specialization: d.specialization,
  subspecialty: d.subspecialty,
  experienceYears: d.experienceYears,
  languagesSpoken: d.languagesSpoken,
  consultationModes: d.consultationModes,
  consultationFeePaise: d.consultationFeePaise,
  bio: d.bio,
});

/** What a submission still needs (the server's rule; the wizard shows the same list). */
export function missingOf(d: Row, specialties: readonly string[]): string[] {
  const m: string[] = [];
  if (!d.degree?.trim()) m.push('Qualifications');
  if (!d.medicalCouncil?.trim() || !d.medicalCouncilRegNo?.trim()) m.push('Registration authority and number');
  if (!d.specialization || !specialties.some((s) => s.toLowerCase() === d.specialization?.trim().toLowerCase()))
    m.push('Specialty from the list');
  if (d.hospital?.kind !== 'INDEPENDENT_PRACTICE' && !d.department?.trim()) m.push('Department');
  if (!d.consultationModes.length) m.push('Consultation modes');
  if (!d.signatureFileId && !d.digitalSignatureUrl) m.push('Signature image');
  if (!d.applicationDocuments.some((x) => x.kind === 'REGISTRATION_CERTIFICATE'))
    m.push('Council registration certificate (upload)');
  return m;
}

async function own(db: Db, userId: string) {
  const d = await db.doctor.findUnique({ where: { userId }, select: onboardingSelect });
  if (!d) throw notFound('Doctor profile');
  return d;
}

async function view(db: Db, d: Row) {
  const [specialties, departments, ws] = await Promise.all([
    db.specialization.findMany({ where: { isActive: true }, orderBy: { name: 'asc' }, select: { name: true } }),
    d.hospitalId
      ? db.hospitalDepartment.findMany({
          where: { hospitalId: d.hospitalId, isActive: true },
          orderBy: { name: 'asc' },
          select: { name: true },
        })
      : Promise.resolve([]),
    workspaceOf(db, d),
  ]);
  const names = specialties.map((s) => s.name);
  return {
    id: d.id,
    version: d.version,
    status: d.status,
    rejectionReason: d.rejectionReason,
    submittedAt: d.onboardingSubmittedAt,
    editable: (EDITABLE as readonly string[]).includes(d.status),
    hospital:
      d.hospitalId && d.hospital
        ? { id: d.hospitalId, name: d.hospital.name, independent: d.hospital.kind === 'INDEPENDENT_PRACTICE' }
        : null,
    profile: profileOf(d),
    workspace: ws,
    hasSignature: !!(d.signatureFileId || d.digitalSignatureUrl),
    documents: d.applicationDocuments.map(documentView),
    specialties: names,
    departments: departments.map((x) => x.name),
    missing: missingOf(d, names),
  };
}

const assertEditable = (d: Row) => {
  if (!(EDITABLE as readonly string[]).includes(d.status))
    throw conflict(
      'ONBOARDING_CLOSED',
      'Your credentials are verified — registration details are changed by your hospital',
    );
};

route(doctorsRouter, {
  method: 'GET',
  path: '/me/onboarding',
  summary: 'My onboarding: profile, the workspace my specialty opens, documents and what is still missing',
  action: 'clinician.profile',
  resource: 'none',
  response: OnboardingOut,
  handler: async ({ db, actor }) => view(db, await own(db, actor?.userId as string)),
});

route(doctorsRouter, {
  method: 'PUT',
  path: '/me/onboarding',
  summary: 'Save my onboarding details (before verification; the hospital and the profession are not editable here)',
  action: 'clinician.profile',
  resource: 'none',
  body: z.strictObject({
    version: z.number().int().min(1),
    fullName: z.string().trim().min(2).max(200),
    degree: z.string().trim().min(2).max(200),
    medicalCouncil: z.string().trim().min(2).max(200),
    medicalCouncilRegNo: z.string().trim().min(3).max(50),
    hprId: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9-]{6,30}$/, 'HPR ID: 6–30 letters, digits or hyphens')
      .nullable()
      .optional(),
    department: z.string().trim().min(2).max(100).nullable().optional(),
    specialization: z.string().trim().min(2).max(200),
    subspecialty: z.string().trim().min(2).max(200).nullable().optional(),
    experienceYears: z.number().int().min(0).max(70),
    languagesSpoken: z.array(z.string().trim().min(2).max(40)).max(20),
    consultationModes: z.array(z.enum(MODES)).min(1).max(2),
    consultationFeePaise: z.number().int().min(0).max(10_000_000),
    bio: z.string().trim().max(2000).nullable().optional(),
  }),
  status: 200,
  response: OnboardingOut,
  handler: async ({ db, actor, body: { version, ...data } }) => {
    const d = await own(db, actor?.userId as string);
    assertEditable(d);
    const listed = await db.specialization.findFirst({
      where: { isActive: true, name: { equals: data.specialization, mode: 'insensitive' } },
      select: { name: true },
    });
    if (!listed) throw badRequest('Choose the specialty from the list');
    if (
      d.medicalCouncilRegNo !== data.medicalCouncilRegNo &&
      (await db.doctor.count({
        where: {
          id: { not: d.id },
          medicalCouncil: data.medicalCouncil,
          medicalCouncilRegNo: data.medicalCouncilRegNo,
        },
      }))
    )
      throw conflict('REGISTRATION_IN_USE', 'This council registration number is already registered');
    const { count } = await db.doctor.updateMany({
      where: { id: d.id, version },
      data: {
        ...data,
        specialization: listed.name,
        consultationModes: [...new Set(data.consultationModes)],
        offersOnlineConsult: data.consultationModes.includes('TELE'),
        version: { increment: 1 },
      },
    });
    if (!count) throw conflict('STALE_VERSION', 'Your profile changed elsewhere. Reload and try again.');
    return view(db, await own(db, actor?.userId as string));
  },
});

route(doctorsRouter, {
  method: 'POST',
  path: '/me/onboarding/submit',
  summary: 'Submit my onboarding for verification by my hospital (everything required must be in place)',
  action: 'clinician.profile',
  resource: 'none',
  idempotent: true,
  body: z.strictObject({ version: z.number().int().min(1) }),
  status: 200,
  response: OnboardingOut,
  handler: async ({ db, actor, body }) => {
    const d = await own(db, actor?.userId as string);
    assertEditable(d);
    const out = await view(db, d);
    if (out.missing.length)
      throw new AppError(422, 'ONBOARDING_INCOMPLETE', `Still needed: ${out.missing.join(', ')}`, {
        missing: out.missing,
      });
    const independent = d.hospital?.kind === 'INDEPENDENT_PRACTICE';
    const { count } = await db.doctor.updateMany({
      where: { id: d.id, version: body.version },
      data: {
        onboardingSubmittedAt: new Date(),
        // Back to review after a rejection; an independent practice is reviewed by the platform.
        status: independent ? 'pending_admin' : 'pending_hospital',
        rejectionReason: null,
        version: { increment: 1 },
      },
    });
    if (!count) throw conflict('STALE_VERSION', 'Your profile changed elsewhere. Reload and try again.');
    // The first-login setup is done once the onboarding is submitted.
    const user = await db.user.findUniqueOrThrow({
      where: { userId: actor?.userId as string },
      select: { metadata: true },
    });
    await db.user.update({
      where: { userId: actor?.userId as string },
      data: { metadata: { ...((user.metadata as Record<string, unknown> | null) ?? {}), firstLoginCompleted: true } },
    });
    if (d.hospitalId && !independent) {
      const admins = await db.hospitalMembership.findMany({
        where: { hospitalId: d.hospitalId, role: 'hospital_admin', status: 'ACTIVE' },
        select: { userId: true },
      });
      for (const a of admins)
        await notifyUser(
          db,
          {
            userId: a.userId,
            type: 'verification',
            title: 'A clinician is ready for verification',
            message: `${d.fullName} submitted their credentials for verification.`,
            metadata: { doctorId: d.id },
          },
          d.hospitalId,
        );
    }
    return view(db, await own(db, actor?.userId as string));
  },
});

route(doctorsRouter, {
  method: 'POST',
  path: '/me/signature',
  summary: 'Upload my signature image (PNG or JPEG; stored encrypted; printed on my documents)',
  action: 'clinician.profile',
  resource: 'none',
  upload: { field: 'file', maxBytes: 2 * 1024 * 1024 },
  rateLimit: 'upload',
  body: z.strictObject({}),
  status: 200,
  response: z.object({ hasSignature: z.literal(true) }),
  handler: async ({ db, actor, file }) => {
    if (!file) throw badRequest('Attach the signature image as the "file" field');
    const d = await own(db, actor?.userId as string);
    const stored = await storeUpload(db, {
      data: file.buffer,
      filename: file.originalname,
      patientId: null,
      hospitalId: d.hospitalId,
      createdBy: actor?.userId as string,
      accept: 'image',
    });
    // The previous file stays in the store (documents already rendered keep their signature).
    await db.doctor.update({
      where: { id: d.id },
      data: { signatureFileId: stored.file.id, version: { increment: 1 } },
    });
    return { hasSignature: true as const };
  },
});

route(doctorsRouter, {
  method: 'GET',
  path: '/me/signature',
  summary: 'My signature image as stored',
  action: 'clinician.profile',
  resource: 'none',
  raw: true,
  response: z.unknown(),
  handler: async ({ db, res, actor }) => {
    const d = await own(db, actor?.userId as string);
    if (!d.signatureFileId) throw notFound('Signature');
    await sendFile(res, db, d.signatureFileId, { disposition: 'inline' });
  },
});

route(doctorsRouter, {
  method: 'POST',
  path: '/me/documents',
  summary: 'Upload a credential document for verification (PDF or image; stored encrypted)',
  action: 'clinician.profile',
  resource: 'none',
  upload: { field: 'file', maxBytes: MAX_UPLOAD_BYTES },
  rateLimit: 'upload',
  body: z.strictObject({ kind: z.enum(DOCTOR_DOCUMENT_KINDS) }),
  response: DocumentOut,
  handler: async ({ db, actor, body, file }) => {
    if (!file) throw badRequest('Attach the document as the "file" field');
    const d = await own(db, actor?.userId as string);
    assertEditable(d);
    if (!d.hospitalId) throw conflict('NO_HOSPITAL', 'Documents are filed with your hospital or practice');
    const doc = await uploadDocument(db, {
      hospitalId: d.hospitalId,
      doctorId: d.id,
      kind: body.kind,
      file,
      uploadedBy: actor?.userId as string,
    });
    return documentView(doc);
  },
});

const DocParams = z.strictObject({ id: z.uuid() });
async function ownDocument(db: Db, userId: string, id: string) {
  const d = await own(db, userId);
  const doc = await db.applicationDocument.findFirst({
    where: { id, doctorId: d.id },
    select: { ...documentSelect, fileId: true },
  });
  if (!doc) throw notFound('Document');
  return { d, doc };
}

route(doctorsRouter, {
  method: 'POST',
  path: '/me/documents/:id/withdraw',
  summary: 'Withdraw a document uploaded in error (kept, marked withdrawn; before verification only)',
  action: 'clinician.profile',
  resource: 'none',
  params: DocParams,
  body: z.strictObject({ version: z.number().int().min(1) }),
  status: 200,
  response: DocumentOut,
  handler: async ({ db, actor, params, body }) => {
    const { d, doc } = await ownDocument(db, actor?.userId as string, params.id);
    assertEditable(d);
    const { count } = await db.applicationDocument.updateMany({
      where: { id: doc.id, version: body.version, withdrawnAt: null },
      data: { withdrawnAt: new Date(), withdrawnBy: actor?.userId as string, version: { increment: 1 } },
    });
    if (!count) throw conflict('STALE_VERSION', 'This document changed elsewhere. Reload and try again.');
    const after = await db.applicationDocument.findUniqueOrThrow({ where: { id: doc.id }, select: documentSelect });
    return documentView(after);
  },
});

route(doctorsRouter, {
  method: 'GET',
  path: '/me/documents/:id/file',
  summary: 'One of my uploaded documents',
  action: 'clinician.profile',
  resource: 'none',
  params: DocParams,
  raw: true,
  response: z.unknown(),
  handler: async ({ db, res, actor, params }) => {
    const { doc } = await ownDocument(db, actor?.userId as string, params.id);
    await sendFile(res, db, doc.fileId, { disposition: 'inline' });
  },
});

export { onboardingSelect, view as onboardingView };
