// Prescription engine (brief §7.0.9): structured items, the five safety gates, and issue
// with persisted override reasons (B-20). The gates themselves are pure
// (@medivault/clinical-core/rx); this module gathers facts and writes the rows.
import { z } from 'zod';
import { Prisma, type PrismaClient } from '@prisma/client';
import {
  checkOverrides,
  runGates,
  type Finding,
  type GateReport,
  type RxFacts,
  type RxItem,
} from '@medivault/clinical-core/rx';
import { siteProblem } from '@medivault/clinical-core/derm';
import { AppError } from '../../platform/http/errors.ts';
import { rxGate } from '../../platform/metrics.ts';
import { gatherFacts } from './facts.ts';

type Db = PrismaClient | Prisma.TransactionClient;

export const RxItemBody = z.strictObject({
  drugText: z.string().trim().min(1).max(200),
  strength: z.string().trim().max(60).optional(),
  form: z.string().trim().max(40).optional(),
  route: z.string().trim().max(40).optional(),
  dose: z.number().positive().max(100_000).optional(),
  doseUnit: z.string().trim().max(20).optional(),
  timesPerDay: z.number().int().min(1).max(24).optional(),
  intervalHours: z.number().positive().max(720).optional(),
  timing: z.string().trim().max(60).optional(),
  durationDays: z.number().int().min(1).max(3650).optional(),
  quantity: z.string().trim().max(40).optional(),
  prn: z.boolean().default(false),
  instructions: z.string().trim().max(500).optional(),
  indication: z.string().trim().max(200).optional(),
  // Dermatology Rx (§7.2): topical / systemic, where a topical is applied (body-map regions
  // with laterality) and a taper.
  category: z.enum(['TOPICAL', 'SYSTEMIC']).optional(),
  applicationSites: z
    .array(
      z.strictObject({
        region: z.string().trim().min(1).max(40),
        side: z.enum(['LEFT', 'RIGHT', 'BILATERAL']).optional(),
      }),
    )
    .max(20)
    .optional()
    .superRefine((sites, ctx) => {
      for (const [i, s] of (sites ?? []).entries()) {
        const p = siteProblem(s);
        if (p) ctx.addIssue({ code: 'custom', path: [i], message: p });
      }
    }),
  taper: z.string().trim().max(300).optional(),
});
export type RxItemInput = z.infer<typeof RxItemBody>;

export const FindingOut = z.object({
  id: z.string(),
  gate: z.enum(['ALLERGY', 'INTERACTION', 'DUPLICATE', 'DOSE', 'POPULATION']),
  rule: z.string(),
  severity: z.enum(['blocked', 'hard_stop', 'major', 'moderate', 'minor']),
  message: z.string(),
  positions: z.array(z.number().int()),
});
export const CheckOut = z.object({
  findings: z.array(FindingOut),
  interactionCoverage: z.literal('LIMITED'),
});

const asGateItems = (items: readonly RxItemInput[]): RxItem[] =>
  items.map((it, i) => ({
    position: i + 1,
    drugText: [it.drugText, it.strength].filter(Boolean).join(' '),
    dose: it.dose ?? null,
    doseUnit: it.doseUnit ?? null,
    timesPerDay: it.timesPerDay ?? null,
    intervalHours: it.intervalHours ?? null,
  }));

export async function checkItems(
  db: Db,
  input: {
    patientId: string;
    items: readonly RxItemInput[];
    draftWeightKg?: number | null;
    prescriptionId?: string;
    isotretinoin?: RxFacts['isotretinoin'];
  },
): Promise<GateReport> {
  const facts = await gatherFacts(db, {
    patientId: input.patientId,
    ...(input.draftWeightKg !== undefined && { draftWeightKg: input.draftWeightKg }),
    ...(input.prescriptionId && { prescriptionId: input.prescriptionId }),
  });
  return runGates(asGateItems(input.items), {
    ...facts,
    ...(input.isotretinoin && { isotretinoin: input.isotretinoin }),
  });
}

/**
 * Refuses issue while a finding is blocked or still needs a reason; returns the findings
 * being overridden (with their reasons) for persistence.
 */
export function requireOverrides(report: GateReport, reasons: Readonly<Record<string, string>>, stepUpFresh: boolean) {
  const { blocked, missing, stepUp } = checkOverrides(report.findings, reasons);
  // Gate metrics (Phase 12.2): triggers by rule, and how each ended. Counted per attempt, so a
  // warning answered with a reason on the next attempt shows as warned, then overridden.
  for (const f of blocked) rxGate.inc({ rule: f.gate, outcome: 'blocked' });
  if (!blocked.length) for (const f of missing) rxGate.inc({ rule: f.gate, outcome: 'warned' });
  if (blocked.length)
    throw new AppError(422, 'SAFETY_BLOCKED', blocked[0]?.message ?? 'This prescription cannot be issued yet', {
      findings: blocked,
    });
  if (missing.length)
    throw new AppError(
      409,
      'OVERRIDE_REQUIRED',
      'Review the safety findings; to proceed, give your clinical reason for each (at least 15 characters)',
      {
        findings: missing,
        all: report.findings,
      },
    );
  if (stepUp && !stepUpFresh)
    throw new AppError(403, 'STEP_UP_REQUIRED', 'Confirm your identity to override an allergy hard stop');
  const overridden = report.findings
    .filter((f) => f.severity === 'hard_stop' || f.severity === 'major')
    .map((f) => ({ finding: f, reason: (reasons[f.id] ?? '').trim() }));
  for (const o of overridden) rxGate.inc({ rule: o.finding.gate, outcome: 'overridden' });
  return overridden;
}

/** Human-readable fields kept in `medicines` so existing patient screens and PDFs read issued items. */
export const legacyView = (items: readonly RxItemInput[]) =>
  items.map((it) => ({
    name: [it.drugText, it.strength, it.form].filter(Boolean).join(' '),
    dose: it.dose !== undefined ? `${it.dose}${it.doseUnit ? ` ${it.doseUnit}` : ''}` : undefined,
    frequency: it.timesPerDay
      ? `${it.timesPerDay} time${it.timesPerDay > 1 ? 's' : ''} a day`
      : it.intervalHours
        ? `every ${it.intervalHours} h`
        : it.prn
          ? 'when needed'
          : undefined,
    duration: it.durationDays ? `${it.durationDays} day${it.durationDays > 1 ? 's' : ''}` : undefined,
    instructions: [it.timing, it.instructions].filter(Boolean).join(' · ') || undefined,
  }));

/** Writes the immutable rows of an issued prescription: items and override reasons. */
export async function persistIssue(
  db: Db,
  prescriptionId: string,
  items: readonly RxItemInput[],
  overrides: ReadonlyArray<{ finding: Finding; reason: string }>,
  actorUserId: string,
) {
  await db.prescriptionItem.createMany({
    data: items.map((it, i) => ({
      prescriptionId,
      position: i + 1,
      drugText: it.drugText,
      strength: it.strength ?? null,
      form: it.form ?? null,
      route: it.route ?? null,
      dose: it.dose ?? null,
      doseUnit: it.doseUnit ?? null,
      timesPerDay: it.timesPerDay ?? null,
      intervalHours: it.intervalHours ?? null,
      timing: it.timing ?? null,
      durationDays: it.durationDays ?? null,
      quantity: it.quantity ?? null,
      prn: it.prn,
      instructions: it.instructions ?? null,
      indication: it.indication ?? null,
      category: it.category ?? null,
      applicationSites: it.applicationSites?.length ? (it.applicationSites as Prisma.InputJsonValue) : Prisma.DbNull,
      taper: it.taper ?? null,
    })),
  });
  if (overrides.length)
    await db.prescriptionOverride.createMany({
      data: overrides.map(({ finding, reason }) => ({
        prescriptionId,
        gate: finding.gate,
        rule: finding.rule,
        severity: finding.severity,
        message: finding.message.slice(0, 500),
        reason,
        actorUserId,
      })),
    });
}

/** The prescriber's registration as printed on the prescription, frozen at issue. */
export async function registrationSnapshot(db: Db, doctorId: string, hospitalId: string) {
  const [d, h] = await Promise.all([
    db.doctor.findUniqueOrThrow({
      where: { id: doctorId },
      select: { fullName: true, degree: true, specialization: true, medicalCouncil: true, medicalCouncilRegNo: true },
    }),
    db.hospital.findUniqueOrThrow({ where: { id: hospitalId }, select: { name: true } }),
  ]);
  return { ...d, hospitalName: h.name, capturedAt: new Date().toISOString() };
}
