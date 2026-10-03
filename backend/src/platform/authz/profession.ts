// Doctor.professionType (brief §3.7). Derived from the registered qualification
// (same rules as migration 20261004000001); canPrescribeMedicines follows from
// it and is never client-settable.
import type { ProfessionType } from '@prisma/client';

export const PROFESSIONS: readonly ProfessionType[] = [
  'MEDICAL_PRACTITIONER',
  'DENTAL_SURGEON',
  'CLINICAL_PSYCHOLOGIST',
  'COUNSELLOR',
  'DIETITIAN',
  'PHYSIOTHERAPIST',
];

export function professionFromDegree(degree: unknown): ProfessionType | null {
  if (typeof degree !== 'string') return null;
  if (/\b(BDS|MDS)\b/i.test(degree)) return 'DENTAL_SURGEON';
  if (/\b(MBBS|MD|MS|DNB|DM|MCH)\b/i.test(degree)) return 'MEDICAL_PRACTITIONER';
  if (/clinical psychology/i.test(degree)) return 'CLINICAL_PSYCHOLOGIST';
  if (/\b(MPT|BPT)\b/i.test(degree)) return 'PHYSIOTHERAPIST';
  if (/(nutrition|dietetic)/i.test(degree)) return 'DIETITIAN';
  return null;
}

export const canPrescribe = (p: ProfessionType | null | undefined) =>
  p === 'MEDICAL_PRACTITIONER' || p === 'DENTAL_SURGEON';
