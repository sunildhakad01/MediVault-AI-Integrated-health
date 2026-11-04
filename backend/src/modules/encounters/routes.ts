// /api/v1/encounters — the clinical encounter lifecycle (brief §7.0.2–7.0.6):
// open from an appointment → autosaved draft (optimistic version) → carry-forward
// confirmations (allergies, current medications) → sign (step-up, obligations, codes
// checked against terminology, content hash, sealed version) → amend (version n+1 with a
// reason; earlier versions stay readable). Drafts are visible only to their author; signed
// versions follow consent. Tenant, patient and clinician come from the appointment and the
// session, never from the request.
import { z } from 'zod';
import type { Prisma, PrismaClient } from '@prisma/client';
import {
  evaluateObligations,
  checkDraft,
  diffValues,
  computeValues,
  type ComputeFacts,
  type DiagnosisEntry,
  type FormDefinition,
  type RuleContext,
} from '@medivault/clinical-core/fields';
import { currentForm, formById } from '@medivault/clinical-core/forms';
import { age } from '@medivault/clinical-core/calc';
import { guardedRouter } from '../../platform/http/policy.ts';
import { DateOnly, Id, Iso, page, cursorArgs, route } from '../../platform/http/route.ts';
import { AppError, conflict, notFound } from '../../platform/http/errors.ts';
import type { ActorContext } from '../../platform/authz/engine.ts';
import { aiAssistedFields, buildContent, contentHash, versionValues, type VersionContent } from './content.ts';
import { DAY, patientReported, platformMedications } from '../prescriptions/facts.ts';
import { AllergyReviewBody, AllergyReviewOut, recordAllergyReview } from './allergies.ts';
import { syncPrecautions } from '../physio/precautions.ts';
import { psychSignCheck } from '../psych/routes.ts';
import { dentalSignCheck, laRecorded } from '../dental/routes.ts';
import { dermContexts } from '@medivault/clinical-core/derm';
import { dermFacts } from '@medivault/clinical-core/forms/dermatology';
import { queueRender } from '../documents/render.ts';
import { resolveWorkspace } from '../../platform/authz/workspace.ts';

export const encountersRouter = guardedRouter('backend/src/modules/encounters/routes.ts');

type Db = PrismaClient | Prisma.TransactionClient;

const STATUSES = ['DRAFT', 'IN_PROGRESS', 'READY_TO_SIGN', 'SIGNED'] as const;
const Uuid = z.uuid();
const Values = z.record(z.string().max(100), z.unknown());

const formOf = (e: { formDefinitionId: string; formDefinitionVersion: number }): FormDefinition => {
  const form = formById(e.formDefinitionId, e.formDefinitionVersion);
  if (!form)
    throw new AppError(500, 'FORM_UNKNOWN', 'This encounter was captured with a form this server does not know');
  return form;
};

const select = {
  id: true,
  hospitalId: true,
  patientId: true,
  clinicianId: true,
  clinician: { select: { fullName: true, userId: true } },
  appointmentId: true,
  workspace: true,
  type: true,
  status: true,
  formDefinitionId: true,
  formDefinitionVersion: true,
  draft: true,
  aiAssistedFields: true,
  recordId: true,
  signedVersionNo: true,
  signedAt: true,
  medicationsReviewedAt: true,
  createdAt: true,
  updatedAt: true,
  version: true,
  allergyReviews: { orderBy: { reviewedAt: 'desc' }, take: 1, select: { id: true, outcome: true, reviewedAt: true } },
} as const satisfies Prisma.EncounterSelect;
type Row = Prisma.EncounterGetPayload<{ select: typeof select }>;

const ObligationsOut = z.object({
  missing: z.array(z.string()),
  recommended: z.array(z.string()),
  hidden: z.array(z.string()),
});
const EncounterOut = z.object({
  id: z.string(),
  patientId: z.string(),
  hospitalId: z.string(),
  clinicianId: z.string(),
  clinicianName: z.string(),
  appointmentId: z.string().nullable(),
  workspace: z.string(),
  type: z.string(),
  status: z.enum(STATUSES),
  form: z.object({ id: z.string(), version: z.number().int() }),
  /** The author's working copy, or — for everyone else — the latest signed version. */
  source: z.enum(['draft', 'signed']),
  values: Values,
  /** Free-text fields filled from an AI draft (author's working copy only; Phase 11.11). */
  aiAssisted: z.array(z.string()),
  computed: z.record(z.string(), z.object({ value: z.number(), calcId: z.string(), calcVersion: z.number().int() })),
  problems: z.record(z.string(), z.string()),
  obligations: ObligationsOut,
  carryForward: z.object({
    allergyReview: z.object({ outcome: z.string(), reviewedAt: Iso }).nullable(),
    medicationsReviewedAt: Iso.nullable(),
  }),
  signedAt: Iso.nullable(),
  signedVersionNo: z.number().int().nullable(),
  version: z.number().int(),
  createdAt: Iso,
  updatedAt: Iso,
});

const isAuthor = (e: { clinicianId: string }, actor: ActorContext | null) =>
  !!actor?.doctorId && actor.doctorId === e.clinicianId;

/** Sex and age for calculators and rules (null when not recorded). */
async function patientFacts(db: Db, patientId: string): Promise<ComputeFacts> {
  const p = await db.patient.findUniqueOrThrow({ where: { id: patientId }, select: { gender: true, dob: true } });
  const years = p.dob ? age(p.dob.toISOString().slice(0, 10), new Date().toISOString().slice(0, 10)) : null;
  const sex = p.gender?.toLowerCase();
  return { sex: sex === 'female' || sex === 'male' ? sex : null, ageYears: years?.ok ? years.value.years : null };
}

/** Facts the rules read besides the form's own fields. */
async function ruleContext(
  db: Db,
  e: Pick<Row, 'id' | 'patientId' | 'type' | 'workspace'>,
  values: Record<string, unknown>,
  actor: ActorContext | null,
): Promise<RuleContext> {
  const [facts, weightBased, given, la] = await Promise.all([
    patientFacts(db, e.patientId),
    db.prescriptionItem.count({
      where: { prescription: { encounterId: e.id, status: { not: 'CANCELLED' } }, doseUnit: { endsWith: '/kg' } },
    }),
    // Psychology: administered instruments drive the deterministic risk workflow (§7.4).
    e.workspace === 'PSYCHOLOGY'
      ? db.instrumentAdministration.findMany({
          where: { encounterId: e.id, voidedAt: null },
          select: { riskEscalation: true },
        })
      : Promise.resolve([]),
    // Dentistry: local anaesthetic in the visit makes a current weight required (§7.3).
    e.workspace === 'DENTISTRY' ? laRecorded(db, e.id) : Promise.resolve(false),
  ]);
  return {
    fields: {
      ...values,
      'rx.weightBasedDrug': weightBased > 0,
      'encounter.type': e.type,
      'psych.riskTriggered': given.some((a) => a.riskEscalation),
      'psych.instrumentsAdministered': given.length > 0,
      // Dermatology: scores are offered by the visit's diagnosis context (§7.2).
      ...(e.workspace === 'DERMATOLOGY' && dermFacts(dermContexts(values['core.diagnoses']))),
      ...(e.workspace === 'DENTISTRY' && { 'dental.laRecorded': la }),
    },
    actor: { ...(actor && { role: actor.role, canPrescribeMedicines: actor.canPrescribe }) },
    patient: { sex: facts.sex, ageYears: facts.ageYears },
  };
}

async function signedValues(
  db: Db,
  e: Pick<Row, 'id' | 'recordId' | 'signedVersionNo'>,
  form: FormDefinition,
  versionNo?: number,
) {
  if (!e.recordId || !e.signedVersionNo) return null;
  const v = await db.clinicalRecordVersion.findUnique({
    where: { recordId_versionNo: { recordId: e.recordId, versionNo: versionNo ?? e.signedVersionNo } },
    select: {
      id: true,
      versionNo: true,
      contentHash: true,
      signedBy: true,
      signedAt: true,
      amendmentReason: true,
      sections: { select: { sectionKey: true, content: true } },
      diagnoses: {
        select: {
          position: true,
          rank: true,
          certainty: true,
          icd10Code: true,
          snomedCode: true,
          display: true,
          freeText: true,
          uncodedReason: true,
        },
      },
      observations: { select: { codeSystem: true, code: true, valueNumeric: true, provenance: true } },
    },
  });
  if (!v) return null;
  const followUp = await db.followUp.findFirst({
    where: { encounterId: e.id, createdAt: { lte: v.signedAt } },
    orderBy: { createdAt: 'desc' },
    select: { dueDate: true, purpose: true },
  });
  const { values, computed } = versionValues(form, {
    sections: v.sections,
    diagnoses: v.diagnoses as Array<DiagnosisEntry & { position: number }>,
    observations: v.observations,
    followUp: followUp ? { dueDate: followUp.dueDate.toISOString().slice(0, 10), purpose: followUp.purpose } : null,
  });
  return { version: v, values, computed };
}

async function view(db: Db, e: Row, actor: ActorContext | null) {
  const form = formOf(e);
  const author = isAuthor(e, actor);
  let source: 'draft' | 'signed' = 'draft';
  let values = (e.draft ?? {}) as Record<string, unknown>;
  let computed: Record<string, { value: number; calcId: string; calcVersion: number }> = {};
  let problems: Record<string, string> = {};
  if (author) {
    const check = checkDraft(form, values);
    problems = check.errors;
    computed = Object.fromEntries(
      Object.entries(computeValues(form, check.values, await patientFacts(db, e.patientId))).map(([k, c]) => [
        k,
        { value: c.value, calcId: c.calcId, calcVersion: c.calcVersion },
      ]),
    );
  } else {
    // Drafts are not visible to other clinicians or the patient (§7.0.4).
    const signed = e.status === 'SIGNED' ? await signedValues(db, e, form) : null;
    if (!signed) throw notFound('Encounter');
    source = 'signed';
    values = signed.values;
    computed = signed.computed;
  }
  const obligations = evaluateObligations(form, await ruleContext(db, e, values, actor));
  const review = e.allergyReviews[0] ?? null;
  return {
    id: e.id,
    patientId: e.patientId,
    hospitalId: e.hospitalId,
    clinicianId: e.clinicianId,
    clinicianName: e.clinician.fullName,
    appointmentId: e.appointmentId,
    workspace: e.workspace,
    type: e.type,
    status: e.status,
    form: { id: form.id, version: form.version },
    source,
    values,
    aiAssisted: author && source === 'draft' ? e.aiAssistedFields : [],
    computed,
    problems,
    obligations,
    carryForward: {
      allergyReview: review ? { outcome: review.outcome, reviewedAt: review.reviewedAt } : null,
      medicationsReviewedAt: e.medicationsReviewedAt,
    },
    signedAt: e.signedAt,
    signedVersionNo: e.signedVersionNo,
    version: e.version,
    createdAt: e.createdAt,
    updatedAt: e.updatedAt,
  };
}

const load = async (db: Db, id: string) => {
  const e = await db.encounter.findUnique({ where: { id }, select });
  if (!e) throw notFound('Encounter');
  return e;
};

/** The author edits; everyone else gets "not found" for an encounter they cannot change. */
const loadOwn = async (db: Db, id: string, actor: ActorContext | null) => {
  const e = await load(db, id);
  if (!isAuthor(e, actor)) throw notFound('Encounter');
  return e;
};

const expectVersion = (e: { version: number }, version: number) => {
  if (e.version !== version)
    throw conflict('VERSION_CONFLICT', 'This encounter changed in another window. Reload to continue.', {
      currentVersion: e.version,
    });
};

// ── open ─────────────────────────────────────────────────────────────────────

route(encountersRouter, {
  method: 'POST',
  path: '/',
  summary: 'Open the encounter for an appointment (returns the existing one if already open)',
  action: 'encounter.write',
  resource: ['appointment', 'body.appointmentId'],
  body: z.strictObject({ appointmentId: Id }),
  response: EncounterOut,
  handler: async ({ db, actor, body }) => {
    const appt = await db.appointment.findUniqueOrThrow({
      where: { id: body.appointmentId },
      select: {
        id: true,
        hospitalId: true,
        patientId: true,
        doctorId: true,
        status: true,
        consultationType: true,
        encounter: { select: { id: true } },
      },
    });
    if (appt.status === 'cancelled' || appt.status === 'no_show')
      throw conflict('APPOINTMENT_CLOSED', `The appointment is ${appt.status.replace('_', ' ')}`);
    if (appt.encounter) return view(db, await load(db, appt.encounter.id), actor);
    // The doctor's specialty picks the workspace (§7.0.1); one not built yet opens as GENERAL.
    const doctor = await db.doctor.findUniqueOrThrow({
      where: { id: appt.doctorId },
      select: { specialization: true },
    });
    // The controlled specialty → workspace map (§7.0.1); unmapped specialties are GENERAL.
    const { workspace: mapped } = await resolveWorkspace(db, doctor.specialization);
    const form = currentForm(mapped) ?? (currentForm('GENERAL') as FormDefinition);
    const seenBefore = await db.encounter.count({
      where: { patientId: appt.patientId, clinicianId: appt.doctorId, status: 'SIGNED' },
    });
    const created = await db.encounter.create({
      data: {
        hospitalId: appt.hospitalId,
        patientId: appt.patientId,
        clinicianId: appt.doctorId,
        appointmentId: appt.id,
        workspace: form.workspace === 'CORE' ? 'GENERAL' : form.workspace,
        type: appt.consultationType === 'online' ? 'TELE' : seenBefore ? 'FOLLOW_UP' : 'NEW',
        formDefinitionId: form.id,
        formDefinitionVersion: form.version,
        createdBy: actor?.userId as string,
      },
      select,
    });
    return view(db, created, actor);
  },
});

route(encountersRouter, {
  method: 'GET',
  path: '/mine',
  summary: 'My encounters in the active hospital (e.g. drafts to resume)',
  action: 'clinician.records',
  resource: 'tenant',
  query: z.strictObject({ status: z.enum(STATUSES).optional() }),
  paginated: true,
  response: z.array(
    z.object({
      id: z.string(),
      patientId: z.string(),
      patientName: z.string(),
      appointmentId: z.string().nullable(),
      workspace: z.string(),
      type: z.string(),
      status: z.enum(STATUSES),
      updatedAt: Iso,
    }),
  ),
  handler: async ({ db, actor, query, page: p }) => {
    const rows = await db.encounter.findMany({
      where: {
        clinicianId: actor?.doctorId ?? '-',
        hospitalId: actor?.activeHospitalId as string,
        ...(query.status && { status: query.status }),
      },
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      select: {
        id: true,
        patientId: true,
        patient: { select: { fullName: true } },
        appointmentId: true,
        workspace: true,
        type: true,
        status: true,
        updatedAt: true,
      },
      ...cursorArgs(p),
    });
    return page(
      rows.map(({ patient, ...r }) => ({ ...r, patientName: patient.fullName })),
      p.take,
    );
  },
});

route(encountersRouter, {
  method: 'GET',
  path: '/patient/:patientId',
  summary: "A patient's signed encounters (plus my own drafts) in this hospital",
  action: 'encounter.detail',
  resource: ['patient', 'params.patientId'],
  params: z.strictObject({ patientId: Id }),
  paginated: true,
  response: z.array(
    z.object({
      id: z.string(),
      clinicianName: z.string(),
      workspace: z.string(),
      type: z.string(),
      status: z.enum(STATUSES),
      signedAt: Iso.nullable(),
      signedVersionNo: z.number().int().nullable(),
      createdAt: Iso,
    }),
  ),
  handler: async ({ db, actor, resource, page: p }) => {
    const rows = await db.encounter.findMany({
      where: {
        patientId: resource?.patientId as string,
        OR: [{ status: 'SIGNED' }, ...(actor?.doctorId ? [{ clinicianId: actor.doctorId }] : [])],
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: {
        id: true,
        clinician: { select: { fullName: true } },
        workspace: true,
        type: true,
        status: true,
        signedAt: true,
        signedVersionNo: true,
        createdAt: true,
      },
      ...cursorArgs(p),
    });
    return page(
      rows.map(({ clinician, ...r }) => ({ ...r, clinicianName: clinician.fullName })),
      p.take,
    );
  },
});

route(encountersRouter, {
  method: 'GET',
  path: '/:id',
  summary: 'An encounter: the working copy for its author, the latest signed version for everyone else',
  action: 'encounter.detail',
  resource: ['encounter', 'params.id'],
  params: z.strictObject({ id: Uuid }),
  response: EncounterOut,
  handler: async ({ db, actor, params }) => view(db, await load(db, params.id), actor),
});

// ── draft ────────────────────────────────────────────────────────────────────

route(encountersRouter, {
  method: 'PUT',
  path: '/:id/draft',
  summary: 'Save the working copy (autosave; optimistic version). Problems are reported, not blocking.',
  action: 'encounter.write',
  resource: ['encounter', 'params.id'],
  params: z.strictObject({ id: Uuid }),
  body: z.strictObject({
    version: z.number().int().min(1),
    values: Values,
    /** Free-text fields the clinician filled from an AI draft (kept only where valid). */
    aiAssisted: z.array(z.string().max(100)).max(100).optional(),
  }),
  response: EncounterOut,
  handler: async ({ db, actor, params, body }) => {
    const e = await loadOwn(db, params.id, actor);
    expectVersion(e, body.version);
    const form = formOf(e);
    // Keep only this form's editable fields; computed values are never stored from input.
    const editable = new Set(form.fields.filter((f) => f.editable).map((f) => f.id));
    const kept = Object.fromEntries(
      Object.entries(body.values).filter(([k, v]) => editable.has(k) && v !== null && v !== undefined),
    );
    if (JSON.stringify(kept).length > 200_000)
      throw new AppError(413, 'DRAFT_TOO_LARGE', 'This encounter is too large to save');
    let status = e.status;
    if (e.status !== 'SIGNED') {
      const check = checkDraft(form, kept);
      const ob = evaluateObligations(form, await ruleContext(db, e, check.values, actor));
      status = Object.keys(check.errors).length === 0 && ob.missing.length === 0 ? 'READY_TO_SIGN' : 'IN_PROGRESS';
    }
    const { count } = await db.encounter.updateMany({
      where: { id: e.id, version: e.version },
      data: {
        draft: kept as Prisma.InputJsonValue,
        aiAssistedFields: aiAssistedFields(form, kept, body.aiAssisted ?? e.aiAssistedFields),
        status,
        version: { increment: 1 },
      },
    });
    if (!count) throw conflict('VERSION_CONFLICT', 'This encounter changed in another window. Reload to continue.');
    return view(db, await load(db, e.id), actor);
  },
});

// ── carry-forward confirmations (§7.0.6 rule 4) ──────────────────────────────

route(encountersRouter, {
  method: 'POST',
  path: '/:id/allergy-review',
  summary: "Review the patient's allergies in this encounter: add, inactivate (with a reason), then state the outcome",
  action: 'encounter.write',
  resource: ['encounter', 'params.id'],
  params: z.strictObject({ id: Uuid }),
  body: AllergyReviewBody,
  status: 200,
  response: AllergyReviewOut,
  handler: async ({ db, actor, params, body }) => {
    const e = await loadOwn(db, params.id, actor);
    return recordAllergyReview(
      db,
      { patientId: e.patientId, hospitalId: e.hospitalId, encounterId: e.id, userId: actor?.userId as string },
      body,
    );
  },
});

const ExternalMed = z.strictObject({
  drugText: z.string().trim().min(1).max(200),
  dose: z.string().trim().max(100).optional(),
  startedOn: DateOnly.optional(),
  prescriber: z.string().trim().max(200).optional(),
});

route(encountersRouter, {
  method: 'POST',
  path: '/:id/medication-review',
  summary: 'Reconcile current medications in this encounter (add or stop medicines from elsewhere), then confirm',
  action: 'encounter.write',
  resource: ['encounter', 'params.id'],
  params: z.strictObject({ id: Uuid }),
  body: z.strictObject({
    add: z.array(ExternalMed).max(30).default([]),
    stop: z.array(Uuid).max(30).default([]),
  }),
  status: 200,
  response: z.object({ medicationsReviewedAt: Iso, externalActive: z.number().int() }),
  handler: async ({ db, actor, params, body }) => {
    const e = await loadOwn(db, params.id, actor);
    const now = new Date();
    for (const id of body.stop) {
      const { count } = await db.externalMedication.updateMany({
        where: { id, patientId: e.patientId, active: true },
        data: { active: false, stoppedBy: actor?.userId as string, stoppedAt: now, version: { increment: 1 } },
      });
      if (!count) throw notFound('Active medication');
    }
    if (body.add.length)
      await db.externalMedication.createMany({
        data: body.add.map(({ startedOn, ...m }) => ({
          ...m,
          ...(startedOn && { startedOn: new Date(`${startedOn}T00:00:00Z`) }),
          patientId: e.patientId,
          hospitalId: e.hospitalId,
          reconciledBy: actor?.userId as string,
          reconciledAt: now,
        })),
      });
    await db.encounter.update({
      where: { id: e.id },
      data: { medicationsReviewedAt: now, medicationsReviewedBy: actor?.userId as string },
    });
    const externalActive = await db.externalMedication.count({ where: { patientId: e.patientId, active: true } });
    return { medicationsReviewedAt: now, externalActive };
  },
});

// ── sign / amend ─────────────────────────────────────────────────────────────

/** Codes must exist in the imported terminology (never invented; §7.0.12). */
async function unknownCodes(db: Db, diagnoses: DiagnosisEntry[]): Promise<string[]> {
  const unknown: string[] = [];
  for (const d of diagnoses) {
    for (const [system, code] of [
      ['ICD10', d.icd10Code],
      ['SNOMED', d.snomedCode],
    ] as const) {
      if (!code) continue;
      const found = await db.terminologyConcept.count({ where: { system, code, active: true } });
      if (!found) unknown.push(`${system} ${code}`);
    }
  }
  return unknown;
}

async function signVersion(db: Db, e: Row, actor: ActorContext, amendmentReason: string | null) {
  const form = formOf(e);
  const check = checkDraft(form, (e.draft ?? {}) as Record<string, unknown>);
  if (Object.keys(check.errors).length)
    throw new AppError(422, 'INVALID_FIELDS', 'Some entries are not valid', { fields: check.errors });
  const ob = evaluateObligations(form, await ruleContext(db, e, check.values, actor));
  if (ob.missing.length)
    throw new AppError(422, 'OBLIGATIONS_MISSING', 'Complete the required fields before signing', {
      fields: ob.missing,
    });

  const review = e.allergyReviews[0] ?? null;
  if (!review)
    throw new AppError(422, 'ALLERGY_REVIEW_REQUIRED', 'Review the allergies in this encounter before signing');
  if (!e.medicationsReviewedAt)
    throw new AppError(422, 'MEDICATION_REVIEW_REQUIRED', 'Confirm the current medications before signing');
  const pendingRx = await db.prescription.count({ where: { encounterId: e.id, status: 'DRAFT' } });
  if (pendingRx) throw conflict('PRESCRIPTION_PENDING', 'Issue or cancel the draft prescription before signing');
  // Psychology: a risk trigger needs a safety plan created or reviewed in this session (§7.4).
  if (e.workspace === 'PSYCHOLOGY') await psychSignCheck(db, e);
  // Dentistry: a valid odontogram, and local anaesthetic within the limit for the weight (§7.3).
  if (e.workspace === 'DENTISTRY') await dentalSignCheck(db, { id: e.id, patientId: e.patientId, draft: check.values });

  const content: VersionContent = buildContent(
    form,
    check.values,
    await patientFacts(db, e.patientId),
    e.aiAssistedFields,
  );
  const unknown = await unknownCodes(db, content.diagnoses);
  if (unknown.length)
    throw new AppError(422, 'UNKNOWN_CODE', 'A diagnosis code is not in the terminology', { codes: unknown });

  const record =
    (e.recordId &&
      (await db.clinicalRecord.findUnique({
        where: { id: e.recordId },
        select: { id: true, currentVersionNo: true },
      }))) ||
    (await db.clinicalRecord.create({
      data: {
        hospitalId: e.hospitalId,
        patientId: e.patientId,
        encounterId: e.id,
        workspace: e.workspace,
        kind: 'encounter',
        createdBy: actor.userId,
      },
      select: { id: true, currentVersionNo: true },
    }));
  const versionNo = record.currentVersionNo + 1;
  const previous =
    versionNo > 1
      ? await db.clinicalRecordVersion.findUnique({
          where: { recordId_versionNo: { recordId: record.id, versionNo: versionNo - 1 } },
          select: { id: true },
        })
      : null;
  const signedAt = new Date();
  const hash = contentHash({
    encounter: {
      id: e.id,
      patientId: e.patientId,
      hospitalId: e.hospitalId,
      clinicianId: e.clinicianId,
      workspace: e.workspace,
      type: e.type,
      appointmentId: e.appointmentId,
    },
    form: { id: form.id, version: form.version },
    versionNo,
    amendsVersionId: previous?.id ?? null,
    amendmentReason,
    content,
    allergyReview: { id: review.id, outcome: review.outcome, reviewedAt: review.reviewedAt },
    medicationsReviewedAt: e.medicationsReviewedAt,
    signedBy: actor.userId,
  });

  // Written unsealed, filled, then sealed: from here on nothing tied to it can change.
  const version = await db.clinicalRecordVersion.create({
    data: {
      recordId: record.id,
      hospitalId: e.hospitalId,
      versionNo,
      contentHash: hash,
      formDefinitionVersion: `${form.id}@${form.version}`,
      signedBy: actor.userId,
      signedAt,
      signatureMethod: 'STEP_UP_REAUTH_V1',
      amendsVersionId: previous?.id ?? null,
      amendmentReason,
      sealed: false,
    },
    select: { id: true },
  });
  const tie = { recordVersionId: version.id, encounterId: e.id, hospitalId: e.hospitalId, patientId: e.patientId };
  if (content.sections.length)
    await db.encounterSection.createMany({
      data: content.sections.map((s) => ({
        ...tie,
        sectionKey: s.sectionKey,
        schemaVersion: s.schemaVersion,
        content: s.content as Prisma.InputJsonValue,
      })),
    });
  if (content.diagnoses.length)
    await db.diagnosis.createMany({
      data: content.diagnoses.map((d, position) => ({ ...tie, position, ...d })),
    });
  if (content.observations.length)
    await db.clinicalObservation.createMany({
      data: content.observations.map((o) => ({
        ...tie,
        codeSystem: o.codeSystem,
        code: o.code,
        display: o.display,
        valueNumeric: o.valueNumeric,
        unit: o.unit,
        provenance: o.provenance,
        effectiveAt: e.createdAt,
        enteredBy: actor.userId,
      })),
    });
  await db.clinicalRecordVersion.update({ where: { id: version.id }, data: { sealed: true } });
  await db.clinicalRecord.update({ where: { id: record.id }, data: { currentVersionNo: versionNo } });

  // Follow-up is operational (it is booked and closed later): a changed plan supersedes the old one.
  // It is stamped with the signing time so each version resolves the plan current when it was signed.
  const fu = content.followUp;
  const open = await db.followUp.findFirst({
    where: { encounterId: e.id, status: 'PLANNED' },
    orderBy: { createdAt: 'desc' },
    select: { id: true, dueDate: true, purpose: true },
  });
  const same = open && fu && open.dueDate.toISOString().slice(0, 10) === fu.dueDate && open.purpose === fu.purpose;
  if (open && !same)
    await db.followUp.update({ where: { id: open.id }, data: { status: 'CANCELLED', version: { increment: 1 } } });
  if (fu && !same)
    await db.followUp.create({
      data: {
        hospitalId: e.hospitalId,
        patientId: e.patientId,
        encounterId: e.id,
        workspace: e.workspace,
        dueDate: new Date(`${fu.dueDate}T00:00:00Z`),
        purpose: fu.purpose,
        createdBy: actor.userId,
        createdAt: signedAt,
      },
    });

  // Physiotherapy: the signed precautions checklist becomes the patient's current set (§7.5).
  if (e.workspace === 'PHYSIOTHERAPY') await syncPrecautions(db, e, check.values, actor.userId, signedAt);
  // Psychology: the author's process notes for this session lock with it.
  if (e.workspace === 'PSYCHOLOGY')
    await db.psychProcessNote.updateMany({
      where: { encounterId: e.id, authorUserId: actor.userId, lockedAt: null },
      data: { lockedAt: signedAt },
    });

  const { count } = await db.encounter.updateMany({
    where: { id: e.id, version: e.version },
    data: {
      status: 'SIGNED',
      signedAt,
      signedBy: actor.userId,
      recordId: record.id,
      signedVersionNo: versionNo,
      version: { increment: 1 },
    },
  });
  if (!count) throw conflict('VERSION_CONFLICT', 'This encounter changed in another window. Reload to continue.');
  // The encounter summary PDF is rendered by the worker after this transaction commits.
  await queueRender(db, { kind: 'ENCOUNTER_SUMMARY', sourceId: e.id, sourceVersion: versionNo }, e.hospitalId);
  return { versionNo, contentHash: hash, provenance: content.provenance };
}

const SignedOut = z.object({
  encounter: EncounterOut,
  versionNo: z.number().int(),
  contentHash: z.string(),
  provenance: z.record(z.string(), z.number().int()),
});

route(encountersRouter, {
  method: 'POST',
  path: '/:id/sign',
  audit: 'SIGN',
  summary:
    'Sign the encounter (step-up; required fields, confirmations, codes and prescriptions checked; sealed version 1)',
  action: 'encounter.write',
  resource: ['encounter', 'params.id'],
  stepUp: true,
  idempotent: true,
  params: z.strictObject({ id: Uuid }),
  body: z.strictObject({ version: z.number().int().min(1) }),
  status: 200,
  response: SignedOut,
  handler: async ({ db, actor, params, body }) => {
    const e = await loadOwn(db, params.id, actor);
    if (e.status === 'SIGNED') throw conflict('ALREADY_SIGNED', 'This encounter is signed — amend it instead');
    expectVersion(e, body.version);
    const out = await signVersion(db, e, actor as ActorContext, null);
    return { encounter: await view(db, await load(db, e.id), actor), ...out };
  },
});

route(encountersRouter, {
  method: 'POST',
  path: '/:id/amend',
  audit: 'AMEND',
  summary: 'Sign the edited working copy of a signed encounter as a new version, with the reason (step-up)',
  action: 'encounter.write',
  resource: ['encounter', 'params.id'],
  stepUp: true,
  idempotent: true,
  params: z.strictObject({ id: Uuid }),
  body: z.strictObject({
    version: z.number().int().min(1),
    reason: z.string().trim().min(10, 'Say why the record is being amended (at least 10 characters)').max(2000),
  }),
  status: 200,
  response: SignedOut,
  handler: async ({ db, actor, params, body }) => {
    const e = await loadOwn(db, params.id, actor);
    if (e.status !== 'SIGNED') throw conflict('NOT_SIGNED', 'Only a signed encounter can be amended — sign it first');
    expectVersion(e, body.version);
    const form = formOf(e);
    const current = await signedValues(db, e, form);
    const draft = checkDraft(form, (e.draft ?? {}) as Record<string, unknown>).values;
    if (current && diffValues(form, current.values, draft).length === 0)
      throw conflict('NO_CHANGES', 'Nothing has changed since the signed version');
    const out = await signVersion(db, e, actor as ActorContext, body.reason);
    return { encounter: await view(db, await load(db, e.id), actor), ...out };
  },
});

// ── versions ─────────────────────────────────────────────────────────────────

route(encountersRouter, {
  method: 'GET',
  path: '/:id/versions',
  summary: 'Signed versions of an encounter',
  action: 'encounter.detail',
  resource: ['encounter', 'params.id'],
  params: z.strictObject({ id: Uuid }),
  response: z.array(
    z.object({
      versionNo: z.number().int(),
      signedAt: Iso,
      signedBy: z.string(),
      contentHash: z.string(),
      amendmentReason: z.string().nullable(),
    }),
  ),
  handler: async ({ db, params }) => {
    const e = await load(db, params.id);
    if (!e.recordId) return [];
    const rows = await db.clinicalRecordVersion.findMany({
      where: { recordId: e.recordId },
      orderBy: { versionNo: 'asc' },
      select: { versionNo: true, signedAt: true, signedBy: true, contentHash: true, amendmentReason: true },
    });
    const names = new Map(
      (
        await db.doctor.findMany({
          where: { userId: { in: [...new Set(rows.map((r) => r.signedBy))] } },
          select: { userId: true, fullName: true },
        })
      ).map((d) => [d.userId, d.fullName]),
    );
    return rows.map((r) => ({ ...r, signedBy: names.get(r.signedBy) ?? 'Clinician' }));
  },
});

route(encountersRouter, {
  method: 'GET',
  path: '/:id/versions/:versionNo',
  summary: 'One signed version, with its changes from the version before',
  action: 'encounter.detail',
  resource: ['encounter', 'params.id'],
  params: z.strictObject({ id: Uuid, versionNo: z.coerce.number().int().min(1).max(10_000) }),
  response: z.object({
    versionNo: z.number().int(),
    signedAt: Iso,
    contentHash: z.string(),
    amendmentReason: z.string().nullable(),
    values: Values,
    computed: z.record(z.string(), z.object({ value: z.number(), calcId: z.string(), calcVersion: z.number().int() })),
    changes: z.array(
      z.object({
        id: z.string(),
        label: z.string(),
        kind: z.enum(['added', 'removed', 'changed']),
        before: z.unknown(),
        after: z.unknown(),
      }),
    ),
  }),
  handler: async ({ db, params }) => {
    const e = await load(db, params.id);
    const form = formOf(e);
    const v = await signedValues(db, e, form, params.versionNo);
    if (!v) throw notFound('Version');
    const before = params.versionNo > 1 ? await signedValues(db, e, form, params.versionNo - 1) : null;
    return {
      versionNo: v.version.versionNo,
      signedAt: v.version.signedAt,
      contentHash: v.version.contentHash,
      amendmentReason: v.version.amendmentReason,
      values: v.values,
      computed: v.computed,
      changes: diffValues(form, before?.values ?? {}, v.values),
    };
  },
});

// ── patient summary for the encounter screen (§7.0.2, §7.0.6) ───────────────

/** Staleness only where the brief sets it (§7.0.6 rule 3): weight (child < 5 y: 30 d), BP. */
const staleAfterDays = (fieldId: string, ageYears: number | null): number | null =>
  fieldId === 'vitals.weight'
    ? ageYears !== null && ageYears < 5
      ? 30
      : 90
    : fieldId.startsWith('vitals.bp')
      ? 30
      : null;

const Carried = z.object({
  value: z.number(),
  unit: z.string().nullable(),
  effectiveAt: Iso,
  stale: z.boolean().nullable(),
});
const ContextOut = z.object({
  patient: z.object({
    id: z.string(),
    uniquePatientId: z.string(),
    fullName: z.string(),
    sex: z.string().nullable(),
    ageYears: z.number().int().nullable(),
    allergyStatus: z.enum(['NO_KNOWN_ALLERGIES', 'KNOWN_ALLERGIES', 'NOT_YET_ASSESSED']),
    allergyStatusRecordedAt: Iso.nullable(),
  }),
  allergies: z.array(
    z.object({
      id: z.string(),
      substanceText: z.string(),
      reaction: z.string().nullable(),
      severity: z.string(),
      certainty: z.string(),
      recordedAt: Iso,
    }),
  ),
  medications: z.object({
    platform: z.array(
      z.object({
        prescriptionId: z.string(),
        drugText: z.string(),
        dose: z.string().nullable(),
        issuedAt: Iso,
        endsOn: z.string().nullable(),
        status: z.enum(['ACTIVE', 'DURATION_NOT_RECORDED', 'LEGACY_UNSTRUCTURED']),
      }),
    ),
    external: z.array(
      z.object({
        id: z.string(),
        drugText: z.string(),
        dose: z.string().nullable(),
        startedOn: z.string().nullable(),
        prescriber: z.string().nullable(),
        reconciledAt: Iso,
      }),
    ),
    /** What the patient typed in their profile: shown, never treated as verified. */
    patientReported: z.string().nullable(),
    history: z.enum(['RECONCILED', 'INSUFFICIENT_HISTORY']),
  }),
  carried: z.record(z.string(), Carried),
  previous: z
    .object({ id: z.string(), signedAt: Iso, clinicianName: z.string(), diagnoses: z.array(z.string()) })
    .nullable(),
});

route(encountersRouter, {
  method: 'GET',
  path: '/:id/context',
  summary:
    'Patient summary for the encounter: allergies, current medications, carried values with dates, last encounter',
  action: 'encounter.detail',
  resource: ['encounter', 'params.id'],
  params: z.strictObject({ id: Uuid }),
  response: ContextOut,
  handler: async ({ db, actor, params }) => {
    const e = await load(db, params.id);
    if (!isAuthor(e, actor) && e.status !== 'SIGNED') throw notFound('Encounter');
    const form = formOf(e);
    const now = Date.now();
    const p = await db.patient.findUniqueOrThrow({
      where: { id: e.patientId },
      select: {
        id: true,
        uniquePatientId: true,
        fullName: true,
        gender: true,
        dob: true,
        allergyStatus: true,
        allergyStatusRecordedAt: true,
        healthInfo: true,
      },
    });
    const years = p.dob ? age(p.dob.toISOString().slice(0, 10), new Date(now).toISOString().slice(0, 10)) : null;
    const ageYears = years?.ok ? years.value.years : null;

    const [allergies, external, platform, reviewed, observations, previous] = await Promise.all([
      db.patientAllergy.findMany({
        where: { patientId: p.id, active: true },
        orderBy: { recordedAt: 'asc' },
        select: { id: true, substanceText: true, reaction: true, severity: true, certainty: true, recordedAt: true },
      }),
      db.externalMedication.findMany({
        where: { patientId: p.id, active: true },
        orderBy: { reconciledAt: 'asc' },
        select: { id: true, drugText: true, dose: true, startedOn: true, prescriber: true, reconciledAt: true },
      }),
      platformMedications(db, p.id, now),
      db.encounter.count({ where: { patientId: p.id, medicationsReviewedAt: { not: null } } }),
      db.clinicalObservation.findMany({
        where: { patientId: p.id, recordVersionId: { not: null }, encounterId: { not: e.id } },
        orderBy: { effectiveAt: 'desc' },
        take: 200,
        select: { codeSystem: true, code: true, valueNumeric: true, unit: true, effectiveAt: true },
      }),
      db.encounter.findFirst({
        where: { patientId: p.id, status: 'SIGNED', id: { not: e.id } },
        orderBy: { signedAt: 'desc' },
        select: {
          id: true,
          signedAt: true,
          signedVersionNo: true,
          recordId: true,
          clinician: { select: { fullName: true } },
        },
      }),
    ]);

    const carried: Record<string, z.input<typeof Carried>> = {};
    for (const f of form.fields) {
      if (f.storage.kind !== 'observation') continue;
      const [system, code] = f.storage.code.split(':');
      const o = observations.find((x) => x.codeSystem === system && x.code === code);
      if (!o || o.valueNumeric === null) continue;
      const limit = staleAfterDays(f.id, ageYears);
      carried[f.id] = {
        value: Number(o.valueNumeric),
        unit: o.unit,
        effectiveAt: o.effectiveAt,
        stale: limit === null ? null : now - o.effectiveAt.getTime() > limit * DAY,
      };
    }

    let prev: z.input<typeof ContextOut>['previous'] = null;
    if (previous?.recordId && previous.signedAt && previous.signedVersionNo) {
      const dx = await db.diagnosis.findMany({
        where: { recordVersion: { recordId: previous.recordId, versionNo: previous.signedVersionNo } },
        orderBy: { position: 'asc' },
        select: { display: true },
      });
      prev = {
        id: previous.id,
        signedAt: previous.signedAt,
        clinicianName: previous.clinician.fullName,
        diagnoses: dx.map((d) => d.display),
      };
    }

    const reported = patientReported(p.healthInfo).medications.join(', ').slice(0, 1000) || null;
    return {
      patient: {
        id: p.id,
        uniquePatientId: p.uniquePatientId,
        fullName: p.fullName,
        sex: p.gender?.toLowerCase() ?? null,
        ageYears,
        allergyStatus: p.allergyStatus,
        allergyStatusRecordedAt: p.allergyStatusRecordedAt,
      },
      allergies,
      medications: {
        platform,
        external: external.map((m) => ({
          ...m,
          startedOn: m.startedOn ? m.startedOn.toISOString().slice(0, 10) : null,
        })),
        patientReported: reported,
        // "Insufficient history" until a clinician has reconciled this patient's medicines once (F-BE-2).
        history: reviewed > 0 || external.length > 0 ? 'RECONCILED' : 'INSUFFICIENT_HISTORY',
      },
      carried,
      previous: prev,
    };
  },
});
