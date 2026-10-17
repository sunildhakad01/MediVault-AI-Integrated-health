// The patient context AI-Vaidya answers from (Phase 11; fixes N-31): built by the API inside
// an RLS transaction for a patient the policy engine authorised, one section per consent
// category the actor holds. The AI service never reads patient data itself.
//
// Deliberately absent: the name and every identifier (MRN, phone, ABHA, address), clinical
// notes, psychotherapy process notes and diagnoses made in the Psychology workspace.
import type { ConsentCategory, Prisma } from '@prisma/client';
import { age } from '@medivault/clinical-core/calc';
import { patientReported, platformMedications } from '../prescriptions/facts.ts';

type Tx = Prisma.TransactionClient;

/** The sections the context can carry and the consent category each needs. */
export const CONTEXT_SECTIONS = {
  DEMOGRAPHICS: ['age', 'sex', 'allergies'],
  DIAGNOSES: ['conditions'],
  PRESCRIPTIONS: ['medications'],
  ENCOUNTERS: ['vitals'],
  LAB: ['renal function'],
} as const satisfies Partial<Record<ConsentCategory, readonly string[]>>;
export type ContextCategory = keyof typeof CONTEXT_SECTIONS;
export const CONTEXT_CATEGORIES = Object.keys(CONTEXT_SECTIONS) as ContextCategory[];

/** LOINC codes of the vitals the general encounter records (clinical-core forms/general). */
const VITALS = {
  '29463-7': 'weight_kg',
  '8480-6': 'systolic_bp',
  '8462-4': 'diastolic_bp',
  '8867-4': 'heart_rate',
  '59408-5': 'spo2',
  '8310-5': 'temperature_c',
} as const;
const CREATININE = '2160-0';

export interface AiPatientContext {
  patient_id: string;
  included: ContextCategory[];
  patient_age: number | null;
  patient_gender: string | null;
  allergy_status: string | null;
  allergies: string[];
  active_conditions: string[];
  current_medications: Array<{ name: string; dose: string | null; prescribed_date: string; status: string }>;
  vitals: (Partial<Record<(typeof VITALS)[keyof typeof VITALS], number>> & { date: string }) | null;
  renal_function: { creatinine_mg_dl: number; date: string } | null;
  available_records: string[];
}

const iso = (d: Date) => d.toISOString().slice(0, 10);

export async function buildPatientContext(
  tx: Tx,
  patientId: string,
  allowed: ReadonlySet<ContextCategory>,
  now = Date.now(),
): Promise<AiPatientContext> {
  const ctx: AiPatientContext = {
    patient_id: patientId,
    included: CONTEXT_CATEGORIES.filter((c) => allowed.has(c)),
    patient_age: null,
    patient_gender: null,
    allergy_status: null,
    allergies: [],
    active_conditions: [],
    current_medications: [],
    vitals: null,
    renal_function: null,
    available_records: [],
  };

  if (allowed.has('DEMOGRAPHICS')) {
    const p = await tx.patient.findUniqueOrThrow({
      where: { id: patientId },
      select: { dob: true, gender: true, allergyStatus: true, healthInfo: true },
    });
    const years = p.dob ? age(iso(p.dob), iso(new Date(now))) : null;
    ctx.patient_age = years?.ok ? years.value.years : null;
    ctx.patient_gender = p.gender ?? null;
    ctx.allergy_status = p.allergyStatus;
    const verified = await tx.patientAllergy.findMany({
      where: { patientId, active: true },
      orderBy: { recordedAt: 'desc' },
      take: 30,
      select: { substanceText: true, reaction: true, severity: true },
    });
    ctx.allergies = [
      ...verified.map((a) =>
        [a.substanceText, a.reaction, a.severity !== 'UNKNOWN' ? a.severity.toLowerCase() : null]
          .filter(Boolean)
          .join(' — '),
      ),
      ...patientReported(p.healthInfo).allergies.map((s) => `${s} (patient-reported)`),
    ];
  }

  if (allowed.has('DIAGNOSES')) {
    const rows = await tx.diagnosis.findMany({
      where: { patientId, encounter: { workspace: { not: 'PSYCHOLOGY' } } },
      orderBy: { createdAt: 'desc' },
      take: 40,
      select: { display: true, icd10Code: true },
    });
    const seen = new Set<string>();
    for (const d of rows) {
      const label = d.icd10Code ? `${d.display} (${d.icd10Code})` : d.display;
      if (seen.has(label)) continue;
      seen.add(label);
      ctx.active_conditions.push(label);
      if (ctx.active_conditions.length === 10) break;
    }
  }

  if (allowed.has('PRESCRIPTIONS')) {
    const [platform, external] = await Promise.all([
      platformMedications(tx, patientId, now),
      tx.externalMedication.findMany({
        where: { patientId, active: true },
        take: 20,
        select: { drugText: true, dose: true },
      }),
    ]);
    ctx.current_medications = [
      ...platform.slice(0, 20).map((m) => ({
        name: m.drugText,
        dose: m.dose,
        prescribed_date: iso(m.issuedAt),
        status: m.status,
      })),
      ...external.map((m) => ({ name: m.drugText, dose: m.dose, prescribed_date: '', status: 'EXTERNAL' })),
    ];
  }

  if (allowed.has('ENCOUNTERS')) {
    const obs = await tx.clinicalObservation.findMany({
      where: { patientId, codeSystem: 'LOINC', code: { in: Object.keys(VITALS) }, recordVersionId: { not: null } },
      orderBy: { effectiveAt: 'desc' },
      take: 60,
      select: { code: true, valueNumeric: true, effectiveAt: true },
    });
    const vitals: Record<string, number> = {};
    let latest: Date | null = null;
    for (const o of obs) {
      const key = VITALS[o.code as keyof typeof VITALS];
      if (o.valueNumeric === null || key in vitals) continue;
      vitals[key] = Number(o.valueNumeric);
      if (!latest || o.effectiveAt > latest) latest = o.effectiveAt;
    }
    if (latest) {
      ctx.vitals = { ...vitals, date: iso(latest) };
      ctx.available_records.push('vitals');
    }
  }

  if (allowed.has('LAB')) {
    const cr = await tx.clinicalObservation.findFirst({
      where: { patientId, codeSystem: 'LOINC', code: CREATININE },
      orderBy: { effectiveAt: 'desc' },
      select: { valueNumeric: true, effectiveAt: true },
    });
    if (cr?.valueNumeric != null) {
      ctx.renal_function = { creatinine_mg_dl: Number(cr.valueNumeric), date: iso(cr.effectiveAt) };
      ctx.available_records.push('lab_results');
    }
  }
  return ctx;
}
