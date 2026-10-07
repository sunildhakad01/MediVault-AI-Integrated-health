// Application documents (N-32): registration certificates and the like uploaded with a doctor's
// onboarding or a hospital / practice application, stored encrypted in the file store (virus
// scanned, metadata stripped from images). They are withdrawn, never deleted; the hospital admin
// (doctors) or a platform administrator (applications) reviews them.
import { z } from 'zod';
import type { Prisma, PrismaClient } from '@prisma/client';
import { Iso, IsoOpt } from '../../platform/http/route.ts';
import { storeUpload } from '../../platform/files/store.ts';

type Db = PrismaClient | Prisma.TransactionClient;

export const DOCTOR_DOCUMENT_KINDS = [
  'REGISTRATION_CERTIFICATE',
  'DEGREE_CERTIFICATE',
  'IDENTITY_PROOF',
  'OTHER',
] as const;
export const HOSPITAL_DOCUMENT_KINDS = [
  'ESTABLISHMENT_REGISTRATION',
  'OWNERSHIP_PROOF',
  'IDENTITY_PROOF',
  'OTHER',
] as const;
export const DOCUMENT_LABELS: Record<string, string> = {
  REGISTRATION_CERTIFICATE: 'Council registration certificate',
  DEGREE_CERTIFICATE: 'Degree certificate',
  IDENTITY_PROOF: 'Proof of identity',
  ESTABLISHMENT_REGISTRATION: 'Establishment registration',
  OWNERSHIP_PROOF: 'Proof of ownership or lease',
  OTHER: 'Other document',
};

export const DocumentOut = z.object({
  id: z.string(),
  kind: z.string(),
  label: z.string(),
  filename: z.string(),
  mimeType: z.string(),
  createdAt: Iso,
  withdrawnAt: IsoOpt,
  version: z.number().int(),
});
export const documentSelect = {
  id: true,
  kind: true,
  createdAt: true,
  withdrawnAt: true,
  version: true,
  file: { select: { filename: true, mimeType: true } },
} as const satisfies Prisma.ApplicationDocumentSelect;
export const documentView = ({
  file,
  ...d
}: Prisma.ApplicationDocumentGetPayload<{ select: typeof documentSelect }>) => ({
  ...d,
  label: DOCUMENT_LABELS[d.kind] ?? d.kind,
  filename: file.filename,
  mimeType: file.mimeType,
});

export async function uploadDocument(
  db: Db,
  input: {
    hospitalId: string;
    doctorId: string | null;
    kind: string;
    file: { buffer: Buffer; originalname: string };
    uploadedBy: string;
  },
) {
  const stored = await storeUpload(db, {
    data: input.file.buffer,
    filename: input.file.originalname,
    patientId: null,
    hospitalId: input.hospitalId,
    createdBy: input.uploadedBy,
    accept: 'document',
  });
  return db.applicationDocument.create({
    data: {
      hospitalId: input.hospitalId,
      doctorId: input.doctorId,
      ownerType: input.doctorId ? 'DOCTOR' : 'HOSPITAL',
      kind: input.kind,
      fileId: stored.file.id,
      uploadedBy: input.uploadedBy,
    },
    select: documentSelect,
  });
}
