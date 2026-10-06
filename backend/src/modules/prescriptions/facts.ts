// The patient facts the prescription gates and the encounter summary read (brief §7.0.2,
// §7.0.9): one definition of "current medicines", allergies (clinician-verified, plus what
// the patient typed — shown as patient-reported, never treated as verified clear), a weight
// inside its staleness window, and eGFR when a creatinine result exists.
import type { Prisma, PrismaClient } from '@prisma/client';
import { age, egfrCkdEpi2021 } from '@medivault/clinical-core/calc';
import type { Allergy, CurrentMed, RxFacts } from '@medivault/clinical-core/rx';

type Db = PrismaClient | Prisma.TransactionClient;

export const DAY = 86_400_000;
/** Medicines issued without a duration are listed (as such) for this long after issue. */
export const UNKNOWN_DURATION_DAYS = 90;
/** LOINC: Creatinine [Mass/volume] in Serum or Plasma (mg/dL). */
const CREATININE = { codeSystem: 'LOINC', code: '2160-0' } as const;
const WEIGHT = { codeSystem: 'LOINC', code: '29463-7' } as const;

export interface PlatformMed {
  prescriptionId: string;
  drugText: string;
  dose: string | null;
  issuedAt: Date;
  endsOn: string | null;
  status: 'ACTIVE' | 'DURATION_NOT_RECORDED' | 'LEGACY_UNSTRUCTURED';
}

/** Medicines from this platform's issued prescriptions that are current today. */
export async function platformMedications(
  db: Db,
  patientId: string,
  now = Date.now(),
  excludePrescriptionId?: string,
): Promise<PlatformMed[]> {
  const prescriptions = await db.prescription.findMany({
    where: {
      patientId,
      status: 'ISSUED',
      deletedAt: null,
      ...(excludePrescriptionId && { id: { not: excludePrescriptionId } }),
    },
    orderBy: { createdAt: 'desc' },
    take: 50,
    select: {
      id: true,
      issuedAt: true,
      createdAt: true,
      medicines: true,
      items: {
        orderBy: { position: 'asc' },
        select: { drugText: true, dose: true, doseUnit: true, durationDays: true },
      },
    },
  });
  const out: PlatformMed[] = [];
  for (const rx of prescriptions) {
    const issuedAt = rx.issuedAt ?? rx.createdAt;
    const recent = now - issuedAt.getTime() <= UNKNOWN_DURATION_DAYS * DAY;
    if (rx.items.length) {
      for (const it of rx.items) {
        const dose = it.dose !== null ? `${Number(it.dose)}${it.doseUnit ? ` ${it.doseUnit}` : ''}` : null;
        if (it.durationDays) {
          const end = issuedAt.getTime() + it.durationDays * DAY;
          if (end >= now)
            out.push({
              prescriptionId: rx.id,
              drugText: it.drugText,
              dose,
              issuedAt,
              endsOn: new Date(end).toISOString().slice(0, 10),
              status: 'ACTIVE',
            });
        } else if (recent) {
          out.push({
            prescriptionId: rx.id,
            drugText: it.drugText,
            dose,
            issuedAt,
            endsOn: null,
            status: 'DURATION_NOT_RECORDED',
          });
        }
      }
    } else if (recent && Array.isArray(rx.medicines)) {
      for (const m of rx.medicines as Array<Record<string, unknown>>) {
        if (typeof m.name === 'string')
          out.push({
            prescriptionId: rx.id,
            drugText: m.name,
            dose: typeof m.dose === 'string' ? m.dose : null,
            issuedAt,
            endsOn: null,
            status: 'LEGACY_UNSTRUCTURED',
          });
      }
    }
  }
  return out;
}

const listOf = (v: unknown): string[] =>
  Array.isArray(v)
    ? v
        .map(String)
        .map((s) => s.trim())
        .filter(Boolean)
    : typeof v === 'string'
      ? v
          .split(/[,;\n]/)
          .map((s) => s.trim())
          .filter(Boolean)
      : [];

/** What the patient typed in their profile (display only; never verifies anything). */
export function patientReported(healthInfo: unknown): { allergies: string[]; medications: string[] } {
  const h = (healthInfo ?? {}) as Record<string, unknown>;
  return { allergies: listOf(h.allergies).slice(0, 30), medications: listOf(h.currentMedications).slice(0, 30) };
}

export interface FactsInput {
  patientId: string;
  /** A weight entered in the current encounter's working copy (fresher than any signed one). */
  draftWeightKg?: number | null;
  /** The prescription being checked (not counted as a current medicine). */
  prescriptionId?: string;
}

export async function gatherFacts(db: Db, input: FactsInput): Promise<RxFacts> {
  const now = Date.now();
  const p = await db.patient.findUniqueOrThrow({
    where: { id: input.patientId },
    select: { dob: true, gender: true, allergyStatus: true, healthInfo: true },
  });
  const years = p.dob ? age(p.dob.toISOString().slice(0, 10), new Date(now).toISOString().slice(0, 10)) : null;
  const ageYears = years?.ok ? years.value.years : null;
  const [verified, external, platform, weight, creatinine] = await Promise.all([
    db.patientAllergy.findMany({
      where: { patientId: input.patientId, active: true },
      select: { id: true, substanceText: true },
    }),
    db.externalMedication.findMany({ where: { patientId: input.patientId, active: true }, select: { drugText: true } }),
    platformMedications(db, input.patientId, now, input.prescriptionId),
    db.clinicalObservation.findFirst({
      where: { patientId: input.patientId, ...WEIGHT, recordVersionId: { not: null } },
      orderBy: { effectiveAt: 'desc' },
      select: { valueNumeric: true, effectiveAt: true },
    }),
    db.clinicalObservation.findFirst({
      where: { patientId: input.patientId, ...CREATININE },
      orderBy: { effectiveAt: 'desc' },
      select: { valueNumeric: true },
    }),
  ]);
  const reported = patientReported(p.healthInfo);
  const allergies: Allergy[] = [
    ...verified.map((a) => ({ id: a.id, substanceText: a.substanceText, source: 'VERIFIED' as const })),
    ...reported.allergies.map((s, i) => ({
      id: `reported-${i}`,
      substanceText: s,
      source: 'PATIENT_REPORTED' as const,
    })),
  ];
  const currentMeds: CurrentMed[] = [
    ...platform.map((m) => ({ drugText: m.drugText, source: 'PLATFORM' as const })),
    ...external.map((m) => ({ drugText: m.drugText, source: 'EXTERNAL' as const })),
    ...reported.medications.map((s) => ({ drugText: s, source: 'PATIENT_REPORTED' as const })),
  ];
  // Weight is current for 90 days (30 under five years) — §7.0.6 rule 3.
  const weightWindow = (ageYears !== null && ageYears < 5 ? 30 : 90) * DAY;
  const signedWeight =
    weight && weight.valueNumeric !== null && now - weight.effectiveAt.getTime() <= weightWindow
      ? Number(weight.valueNumeric)
      : null;
  const sex = p.gender?.toLowerCase();
  let egfr: number | null = null;
  if (creatinine?.valueNumeric != null && ageYears !== null && (sex === 'female' || sex === 'male')) {
    const r = egfrCkdEpi2021(Number(creatinine.valueNumeric), ageYears, sex);
    egfr = r.ok ? r.value : null;
  }
  return {
    allergyStatus: p.allergyStatus,
    allergies,
    currentMeds,
    ageYears,
    weightKg: input.draftWeightKg ?? signedWeight,
    egfr,
    pregnant: null,
    lactating: null,
  };
}
