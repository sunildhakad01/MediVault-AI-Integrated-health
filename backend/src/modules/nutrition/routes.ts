// /api/v1/nutrition — the Nutrition & Dietetics workspace (brief §7.1):
// - diet plans are written inside the author's NUTRITION encounter (draft → publish); a
//   published version is immutable, a later one needs a reason, older ones stay viewable
//   and diffable; the safety guards run on the encounter's own facts at publication;
// - clinicians' own templates are cloned into a draft (none are seeded);
// - the clinician's nutrition summary (weights with dates and provenance, BMI band, waist,
//   WHR, plan, follow-up, dropout risk) and the patient's view of their plan and weight log.
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Prisma, PrismaClient } from '@prisma/client';
import { computeValues, checkDraft } from '@medivault/clinical-core/fields';
import { formById } from '@medivault/clinical-core/forms';
import { age, bmiBandIn } from '@medivault/clinical-core/calc';
import {
  checkPlan,
  blocking,
  diffPlans,
  planProblems,
  DIET_PATTERNS,
  HOUSEHOLD_UNITS,
  MEAL_SLOTS,
  RULE_KINDS,
  type DietPlanContent,
  type PlanFinding,
} from '@medivault/clinical-core/nutrition';
import { guardedRouter } from '../../platform/http/policy.ts';
import { DateOnly, Id, Iso, IsoOpt, route } from '../../platform/http/route.ts';
import { AppError, badRequest, conflict, notFound } from '../../platform/http/errors.ts';
import type { ActorContext } from '../../platform/authz/engine.ts';
import { canonicalJSON } from '../../platform/audit/chain.ts';
import { notifyUser } from '../../platform/outbox/outbox.ts';
import { queueRender } from '../documents/render.ts';

export const nutritionRouter = guardedRouter('backend/src/modules/nutrition/routes.ts');

type Db = PrismaClient | Prisma.TransactionClient;
const DAY = 86_400_000;

// ── plan content (strict input; semantic checks are planProblems) ─────────────

const Item = z.strictObject({
  food: z.string().trim().min(1).max(200),
  portion: z.number().positive().max(50),
  unit: z.enum(HOUSEHOLD_UNITS),
  gramsEquivalent: z.number().positive().max(5000).optional(),
  alternatives: z.array(z.string().trim().min(1).max(200)).max(10).optional(),
});
const Meal = z.strictObject({
  slot: z.enum(MEAL_SLOTS),
  time: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .optional(),
  items: z.array(Item).min(1).max(30),
});
const Targets = z.strictObject({
  energyKcal: z.number().min(400).max(6000).optional(),
  proteinG: z.number().min(0).max(400).optional(),
  carbsG: z.number().min(0).max(1000).optional(),
  fatG: z.number().min(0).max(400).optional(),
  fibreG: z.number().min(0).max(150).optional(),
  fluidMl: z.number().min(0).max(8000).optional(),
  goalWeightKg: z.number().min(2).max(300).optional(),
});
export const PlanContent = z.strictObject({
  pattern: z.enum(DIET_PATTERNS),
  language: z.enum(['en', 'hi']),
  targets: Targets,
  meals: z.array(Meal).max(MEAL_SLOTS.length),
  rules: z.array(z.strictObject({ kind: z.enum(RULE_KINDS), text: z.string().trim().min(1).max(500) })).max(40),
  exercise: z.string().trim().min(1).max(1000).optional(),
  followUpDate: DateOnly.optional(),
  floorOverrideReason: z.string().trim().max(500).optional(),
});

const Finding = z.object({ rule: z.string(), severity: z.enum(['block', 'warn']), message: z.string() });
const Basis = z.object({
  sex: z.string().nullable(),
  ageYears: z.number().nullable(),
  heightCm: z.number().nullable(),
  weightKg: z.number().nullable(),
  tdeeKcal: z.number().nullable(),
  eatingConcern: z.boolean(),
  eatingConcernDecision: z.string().nullable(),
});
const VersionOut = z.object({
  id: z.string(),
  planId: z.string(),
  versionNo: z.number().int(),
  status: z.enum(['DRAFT', 'PUBLISHED', 'SUPERSEDED']),
  encounterId: z.string().nullable(),
  authorName: z.string(),
  reasonForChange: z.string().nullable(),
  content: PlanContent,
  publishedAt: IsoOpt,
  version: z.number().int(),
});
const versionSelect = {
  id: true,
  planId: true,
  versionNo: true,
  status: true,
  encounterId: true,
  author: { select: { fullName: true } },
  reasonForChange: true,
  content: true,
  publishedAt: true,
  version: true,
} as const satisfies Prisma.NutritionDietPlanVersionSelect;
const versionView = ({
  author,
  content,
  ...v
}: Prisma.NutritionDietPlanVersionGetPayload<{ select: typeof versionSelect }>) => ({
  ...v,
  authorName: author.fullName,
  content: content as unknown as DietPlanContent,
});

// ── facts behind the guards ──────────────────────────────────────────────────

async function encounterFor(db: Db, encounterId: string, actor: ActorContext | null) {
  const e = await db.encounter.findUnique({
    where: { id: encounterId },
    select: {
      id: true,
      hospitalId: true,
      patientId: true,
      clinicianId: true,
      workspace: true,
      draft: true,
      formDefinitionId: true,
      formDefinitionVersion: true,
    },
  });
  if (!e || e.clinicianId !== actor?.doctorId) throw notFound('Encounter');
  if (e.workspace !== 'NUTRITION') throw conflict('NOT_NUTRITION', 'Diet plans are written in a nutrition encounter');
  return e;
}

/** What the guards need, from the encounter's working copy and the patient record. */
async function planBasis(db: Db, e: Awaited<ReturnType<typeof encounterFor>>): Promise<z.infer<typeof Basis>> {
  const form = formById(e.formDefinitionId, e.formDefinitionVersion);
  if (!form)
    throw new AppError(500, 'FORM_UNKNOWN', 'This encounter was captured with a form this server does not know');
  const p = await db.patient.findUniqueOrThrow({ where: { id: e.patientId }, select: { gender: true, dob: true } });
  const years = p.dob ? age(p.dob.toISOString().slice(0, 10), new Date().toISOString().slice(0, 10)) : null;
  const g = p.gender?.toLowerCase();
  const sex = g === 'female' || g === 'male' ? g : null;
  const ageYears = years?.ok ? years.value.years : null;
  const values = checkDraft(form, (e.draft ?? {}) as Record<string, unknown>).values;
  const computed = computeValues(form, values, { sex, ageYears });
  const concerns = Array.isArray(values['nutrition.eatingConcern'])
    ? (values['nutrition.eatingConcern'] as string[])
    : [];
  const decision = values['nutrition.eatingConcernDecision'];
  return {
    sex,
    ageYears,
    heightCm: typeof values['vitals.height'] === 'number' ? (values['vitals.height'] as number) : null,
    weightKg: typeof values['vitals.weight'] === 'number' ? (values['vitals.weight'] as number) : null,
    tdeeKcal: computed['nutrition.tdee']?.value ?? null,
    eatingConcern: concerns.some((c) => c !== 'NONE_IDENTIFIED'),
    eatingConcernDecision: decision === 'REFER' || decision === 'CONTINUE_WITH_RATIONALE' ? decision : null,
  };
}

const findingsFor = (content: DietPlanContent, b: z.infer<typeof Basis>): PlanFinding[] =>
  checkPlan({
    sex: b.sex === 'female' || b.sex === 'male' ? b.sex : null,
    ageYears: b.ageYears,
    heightCm: b.heightCm,
    tdeeKcal: b.tdeeKcal,
    energyKcal: content.targets.energyKcal ?? null,
    goalWeightKg: content.targets.goalWeightKg ?? null,
    floorOverrideReason: content.floorOverrideReason ?? null,
    eatingConcern: b.eatingConcern,
    eatingConcernDecision: b.eatingConcernDecision as 'REFER' | 'CONTINUE_WITH_RATIONALE' | null,
  });

const planState = async (db: Db, hospitalId: string, patientId: string) =>
  db.nutritionDietPlan.findUnique({
    where: { hospitalId_patientId: { hospitalId, patientId } },
    select: {
      id: true,
      currentVersionId: true,
      versions: { orderBy: { versionNo: 'desc' }, select: versionSelect },
    },
  });

const EditorOut = z.object({
  planId: z.string().nullable(),
  draft: VersionOut.nullable(),
  current: VersionOut.nullable(),
  basis: Basis,
  findings: z.array(Finding),
  problems: z.array(z.string()),
});

async function editorView(db: Db, e: Awaited<ReturnType<typeof encounterFor>>) {
  const plan = await planState(db, e.hospitalId, e.patientId);
  const draft = plan?.versions.find((v) => v.status === 'DRAFT') ?? null;
  const current = plan?.versions.find((v) => v.id === plan.currentVersionId) ?? null;
  const basis = await planBasis(db, e);
  const content = (draft?.content ?? null) as unknown as DietPlanContent | null;
  return {
    planId: plan?.id ?? null,
    draft: draft ? versionView(draft) : null,
    current: current ? versionView(current) : null,
    basis,
    findings: content ? findingsFor(content, basis) : [],
    problems: content ? planProblems(content) : [],
  };
}

// ── clinician: the plan inside a nutrition encounter ─────────────────────────

const EncounterParams = z.strictObject({ encounterId: z.uuid() });

route(nutritionRouter, {
  method: 'GET',
  path: '/encounters/:encounterId/plan',
  summary: 'The diet plan being written in my nutrition encounter, the current plan, and the safety findings',
  action: 'nutrition.plan.write',
  resource: ['encounter', 'params.encounterId'],
  params: EncounterParams,
  response: EditorOut,
  handler: async ({ db, actor, params }) => editorView(db, await encounterFor(db, params.encounterId, actor)),
});

route(nutritionRouter, {
  method: 'PUT',
  path: '/encounters/:encounterId/plan',
  summary: 'Save the diet plan draft (starts one from the current plan when there is none)',
  action: 'nutrition.plan.write',
  resource: ['encounter', 'params.encounterId'],
  params: EncounterParams,
  body: z.strictObject({ version: z.number().int().min(1).optional(), content: PlanContent }),
  status: 200,
  response: EditorOut,
  handler: async ({ db, actor, params, body }) => {
    const e = await encounterFor(db, params.encounterId, actor);
    const a = actor as ActorContext;
    const plan =
      (await planState(db, e.hospitalId, e.patientId)) ??
      (await db.nutritionDietPlan.create({
        data: { hospitalId: e.hospitalId, patientId: e.patientId, createdBy: a.userId },
        select: { id: true, currentVersionId: true, versions: { select: versionSelect } },
      }));
    const draft = plan.versions.find((v) => v.status === 'DRAFT');
    if (draft) {
      if (body.version !== draft.version)
        throw conflict('VERSION_CONFLICT', 'This plan changed in another window. Reload to continue.', {
          currentVersion: draft.version,
        });
      const { count } = await db.nutritionDietPlanVersion.updateMany({
        where: { id: draft.id, version: draft.version, status: 'DRAFT' },
        data: { content: body.content as Prisma.InputJsonValue, encounterId: e.id, version: { increment: 1 } },
      });
      if (!count) throw conflict('VERSION_CONFLICT', 'This plan changed in another window. Reload to continue.');
    } else {
      const latest = plan.versions.reduce((n, v) => Math.max(n, v.versionNo), 0);
      await db.nutritionDietPlanVersion.create({
        data: {
          planId: plan.id,
          hospitalId: e.hospitalId,
          patientId: e.patientId,
          versionNo: latest + 1,
          encounterId: e.id,
          authorDoctorId: a.doctorId as string,
          authorUserId: a.userId,
          previousVersionId: plan.currentVersionId,
          content: body.content as Prisma.InputJsonValue,
        },
      });
    }
    return editorView(db, e);
  },
});

route(nutritionRouter, {
  method: 'POST',
  path: '/encounters/:encounterId/plan/publish',
  summary:
    'Publish the draft as the patient’s current plan (safety guards; a reason for every version after the first)',
  action: 'nutrition.plan.write',
  resource: ['encounter', 'params.encounterId'],
  idempotent: true,
  params: EncounterParams,
  body: z.strictObject({
    version: z.number().int().min(1),
    reasonForChange: z
      .string()
      .trim()
      .min(10, 'Say why the plan changed (at least 10 characters)')
      .max(1000)
      .optional(),
  }),
  status: 200,
  response: EditorOut,
  handler: async ({ db, actor, params, body }) => {
    const e = await encounterFor(db, params.encounterId, actor);
    const plan = await planState(db, e.hospitalId, e.patientId);
    const draft = plan?.versions.find((v) => v.status === 'DRAFT');
    if (!plan || !draft) throw conflict('NO_DRAFT', 'There is no draft plan to publish');
    if (draft.version !== body.version)
      throw conflict('VERSION_CONFLICT', 'This plan changed in another window. Reload to continue.');
    const content = draft.content as unknown as DietPlanContent;
    const problems = planProblems(content);
    if (problems.length) throw new AppError(422, 'PLAN_INVALID', problems[0] as string, { problems });
    const basis = await planBasis(db, e);
    const findings = findingsFor(content, basis);
    const blocked = blocking(findings);
    if (blocked.length)
      throw new AppError(422, 'PLAN_UNSAFE', blocked[0]?.message ?? 'This plan cannot be published', {
        findings: blocked,
      });
    if (draft.versionNo > 1 && !body.reasonForChange)
      throw badRequest('Say why the plan changed (at least 10 characters)');
    const safety = { basis, findings, checkedAt: new Date().toISOString() };
    const reason = draft.versionNo > 1 ? (body.reasonForChange as string) : null;
    const contentHash = createHash('sha256')
      .update(
        canonicalJSON({
          planId: plan.id,
          versionNo: draft.versionNo,
          previousVersionId: plan.currentVersionId,
          reasonForChange: reason,
          content,
          safety: { basis, findings },
        }),
      )
      .digest('hex');
    if (plan.currentVersionId)
      await db.nutritionDietPlanVersion.update({
        where: { id: plan.currentVersionId },
        data: { status: 'SUPERSEDED' },
      });
    const { count } = await db.nutritionDietPlanVersion.updateMany({
      where: { id: draft.id, version: draft.version, status: 'DRAFT' },
      data: {
        status: 'PUBLISHED',
        publishedAt: new Date(),
        contentHash,
        safety: safety as unknown as Prisma.InputJsonValue,
        reasonForChange: reason,
        previousVersionId: plan.currentVersionId,
        encounterId: e.id,
        version: { increment: 1 },
      },
    });
    if (!count) throw conflict('VERSION_CONFLICT', 'This plan changed in another window. Reload to continue.');
    await db.nutritionDietPlan.update({
      where: { id: plan.id },
      data: { currentVersionId: draft.id, version: { increment: 1 } },
    });
    await queueRender(db, { kind: 'DIET_PLAN', sourceId: plan.id, sourceVersion: draft.versionNo }, e.hospitalId);
    const patient = await db.patient.findUniqueOrThrow({ where: { id: e.patientId }, select: { userId: true } });
    if (patient.userId)
      await notifyUser(
        db,
        {
          userId: patient.userId,
          type: 'diet_plan',
          title: 'Your diet plan',
          message: `Your diet plan (version ${draft.versionNo}) is ready to view.`,
          metadata: { planId: plan.id, versionNo: draft.versionNo },
        },
        e.hospitalId,
      );
    return editorView(db, e);
  },
});

route(nutritionRouter, {
  method: 'POST',
  path: '/encounters/:encounterId/plan/from-template',
  summary: 'Start (or replace) the draft from one of my hospital’s saved templates',
  action: 'nutrition.plan.write',
  resource: ['encounter', 'params.encounterId'],
  params: EncounterParams,
  body: z.strictObject({ templateId: z.uuid(), version: z.number().int().min(1).optional() }),
  status: 200,
  response: EditorOut,
  handler: async ({ db, actor, params, body }) => {
    const e = await encounterFor(db, params.encounterId, actor);
    const t = await db.nutritionPlanTemplate.findFirst({
      where: { id: body.templateId, hospitalId: e.hospitalId, archivedAt: null },
      select: { content: true },
    });
    if (!t) throw notFound('Template');
    const content = PlanContent.parse(t.content);
    const plan = await planState(db, e.hospitalId, e.patientId);
    const draft = plan?.versions.find((v) => v.status === 'DRAFT');
    const a = actor as ActorContext;
    if (draft) {
      const { count } = await db.nutritionDietPlanVersion.updateMany({
        where: { id: draft.id, version: body.version ?? -1, status: 'DRAFT' },
        data: { content: content as Prisma.InputJsonValue, version: { increment: 1 } },
      });
      if (!count) throw conflict('VERSION_CONFLICT', 'This plan changed in another window. Reload to continue.');
    } else {
      const p =
        plan ??
        (await db.nutritionDietPlan.create({
          data: { hospitalId: e.hospitalId, patientId: e.patientId, createdBy: a.userId },
          select: { id: true, currentVersionId: true, versions: { select: versionSelect } },
        }));
      await db.nutritionDietPlanVersion.create({
        data: {
          planId: p.id,
          hospitalId: e.hospitalId,
          patientId: e.patientId,
          versionNo: p.versions.reduce((n, v) => Math.max(n, v.versionNo), 0) + 1,
          encounterId: e.id,
          authorDoctorId: a.doctorId as string,
          authorUserId: a.userId,
          previousVersionId: p.currentVersionId,
          content: content as Prisma.InputJsonValue,
        },
      });
    }
    return editorView(db, e);
  },
});

// ── templates (a clinician's own saved plans; none are seeded) ───────────────

const TemplateOut = z.object({
  id: z.string(),
  name: z.string(),
  pattern: z.string(),
  energyKcal: z.number().nullable(),
  createdAt: Iso,
});

route(nutritionRouter, {
  method: 'GET',
  path: '/templates',
  summary: 'Diet plan templates saved in my hospital',
  action: 'nutrition.templates',
  resource: 'tenant',
  response: z.array(TemplateOut),
  handler: async ({ db, actor }) => {
    const rows = await db.nutritionPlanTemplate.findMany({
      where: { hospitalId: actor?.activeHospitalId as string, archivedAt: null },
      orderBy: { name: 'asc' },
      select: { id: true, name: true, content: true, createdAt: true },
    });
    return rows.map(({ content, ...t }) => {
      const c = content as unknown as DietPlanContent;
      return { ...t, pattern: c.pattern, energyKcal: c.targets?.energyKcal ?? null };
    });
  },
});

route(nutritionRouter, {
  method: 'POST',
  path: '/templates',
  summary: 'Save a plan as a template for my hospital (no patient details are kept)',
  action: 'nutrition.templates',
  resource: 'tenant',
  body: z.strictObject({ name: z.string().trim().min(3).max(120), content: PlanContent }),
  response: TemplateOut,
  handler: async ({ db, actor, body }) => {
    // A template carries no patient-specific override.
    const content: DietPlanContent = { ...body.content, floorOverrideReason: undefined };
    const problems = planProblems(content as DietPlanContent);
    if (problems.length) throw new AppError(422, 'PLAN_INVALID', problems[0] as string, { problems });
    const t = await db.nutritionPlanTemplate.create({
      data: {
        hospitalId: actor?.activeHospitalId as string,
        ownerUserId: actor?.userId as string,
        name: body.name,
        content: content as unknown as Prisma.InputJsonValue,
      },
      select: { id: true, name: true, createdAt: true },
    });
    return { ...t, pattern: content.pattern, energyKcal: content.targets.energyKcal ?? null };
  },
});

// ── versions (clinicians with consent; the patient their own) ───────────────

route(nutritionRouter, {
  method: 'GET',
  path: '/plans/:planId/versions',
  summary: 'Published versions of a diet plan',
  action: 'nutrition.read',
  resource: ['diet_plan', 'params.planId'],
  params: z.strictObject({ planId: z.uuid() }),
  response: z.array(VersionOut.omit({ content: true })),
  handler: async ({ db, params }) => {
    const rows = await db.nutritionDietPlanVersion.findMany({
      where: { planId: params.planId, status: { in: ['PUBLISHED', 'SUPERSEDED'] } },
      orderBy: { versionNo: 'asc' },
      select: versionSelect,
    });
    return rows.map((r) => {
      const v = versionView(r);
      return {
        id: v.id,
        planId: v.planId,
        versionNo: v.versionNo,
        status: v.status,
        encounterId: v.encounterId,
        authorName: v.authorName,
        reasonForChange: v.reasonForChange,
        publishedAt: v.publishedAt,
        version: v.version,
      };
    });
  },
});

route(nutritionRouter, {
  method: 'GET',
  path: '/plans/:planId/versions/:versionNo',
  summary: 'One published version of a diet plan, with its changes from the version before',
  action: 'nutrition.read',
  resource: ['diet_plan', 'params.planId'],
  params: z.strictObject({ planId: z.uuid(), versionNo: z.coerce.number().int().min(1).max(10_000) }),
  response: VersionOut.extend({
    changes: z.array(
      z.object({
        path: z.string(),
        kind: z.enum(['added', 'removed', 'changed']),
        before: z.unknown(),
        after: z.unknown(),
      }),
    ),
  }),
  handler: async ({ db, params }) => {
    const rows = await db.nutritionDietPlanVersion.findMany({
      where: {
        planId: params.planId,
        versionNo: { in: [params.versionNo, params.versionNo - 1] },
        status: { in: ['PUBLISHED', 'SUPERSEDED'] },
      },
      select: versionSelect,
    });
    const v = rows.find((r) => r.versionNo === params.versionNo);
    if (!v) throw notFound('Version');
    const before = rows.find((r) => r.versionNo === params.versionNo - 1);
    return {
      ...versionView(v),
      changes: diffPlans(
        before ? (before.content as unknown as DietPlanContent) : null,
        v.content as unknown as DietPlanContent,
      ),
    };
  },
});

// ── summaries: clinician dashboard and the patient's own view ────────────────

const WEIGHT = { codeSystem: 'LOINC', code: '29463-7' } as const;
const Point = z.object({ at: Iso, value: z.number(), source: z.enum(['clinic', 'patient-reported']) });
const SummaryOut = z.object({
  weights: z.array(Point),
  adherence: z.array(Point),
  latest: z.object({
    weightKg: z.number().nullable(),
    bmi: z.number().nullable(),
    bmiBand: z.string().nullable(),
    waistCm: z.number().nullable(),
    whr: z.number().nullable(),
    measuredAt: IsoOpt,
  }),
  previousWeightKg: z.number().nullable(),
  plan: z
    .object({ planId: z.string(), versionNo: z.number().int(), publishedAt: IsoOpt, content: PlanContent })
    .nullable(),
  nextFollowUp: z.string().nullable(),
  dropoutRisk: z.boolean(),
});

async function nutritionSummary(db: Db, patientId: string, hospitalId: string | null) {
  const [obs, plan, follow, lastEncounter] = await Promise.all([
    db.clinicalObservation.findMany({
      where: {
        patientId,
        OR: [{ recordVersionId: { not: null } }, { provenance: 'P4_PATIENT_REPORTED' }],
        code: { in: [WEIGHT.code, '39156-5', 'nutrition.waist', 'nutrition.adherence'] },
      },
      orderBy: { effectiveAt: 'asc' },
      take: 500,
      select: { code: true, valueNumeric: true, effectiveAt: true, provenance: true, recordVersionId: true },
    }),
    db.nutritionDietPlan.findFirst({
      where: { patientId, ...(hospitalId && { hospitalId }), currentVersionId: { not: null } },
      orderBy: { updatedAt: 'desc' },
      select: { id: true, currentVersion: { select: { versionNo: true, publishedAt: true, content: true } } },
    }),
    db.followUp.findFirst({
      where: { patientId, workspace: 'NUTRITION', status: { in: ['PLANNED', 'BOOKED'] } },
      orderBy: { dueDate: 'asc' },
      select: { dueDate: true },
    }),
    db.encounter.findFirst({
      where: { patientId, workspace: 'NUTRITION', status: 'SIGNED' },
      orderBy: { signedAt: 'desc' },
      select: { signedAt: true },
    }),
  ]);
  // WHR is computed (not an observation): from the latest signed nutrition version's computed values.
  const computedRow = await db.encounterSection.findFirst({
    where: { patientId, sectionKey: '_computed', encounter: { workspace: 'NUTRITION' } },
    orderBy: { createdAt: 'desc' },
    select: { content: true },
  });
  const whrValue =
    (computedRow?.content as Record<string, { value?: number }> | undefined)?.['nutrition.whr']?.value ?? null;
  const series = (code: string) =>
    obs
      .filter((o) => o.code === code && o.valueNumeric !== null)
      .map((o) => ({
        at: o.effectiveAt,
        value: Number(o.valueNumeric),
        source: o.provenance === 'P4_PATIENT_REPORTED' ? ('patient-reported' as const) : ('clinic' as const),
      }));
  const weights = series(WEIGHT.code);
  const clinicWeights = weights.filter((w) => w.source === 'clinic');
  const lastClinic = obs.filter((o) => o.recordVersionId !== null);
  const latestOf = (code: string) => {
    const o = [...lastClinic].reverse().find((x) => x.code === code && x.valueNumeric !== null);
    return o ? Number(o.valueNumeric) : null;
  };
  const bmi = latestOf('39156-5');
  const band = bmi !== null ? bmiBandIn(bmi) : null;
  const latestWeight = clinicWeights.at(-1) ?? null;
  // Dropout risk (§7.0.15): the planned follow-up is overdue and no nutrition encounter happened since it fell due.
  const due = follow?.dueDate ?? null;
  const dropoutRisk =
    !!due && due.getTime() < Date.now() - DAY && !(lastEncounter?.signedAt && lastEncounter.signedAt >= due);
  return {
    weights,
    adherence: series('nutrition.adherence'),
    latest: {
      weightKg: latestWeight?.value ?? null,
      bmi,
      bmiBand: band?.ok ? band.value : null,
      waistCm: latestOf('nutrition.waist'),
      whr: whrValue,
      measuredAt: latestWeight?.at ?? null,
    },
    previousWeightKg: clinicWeights.length > 1 ? (clinicWeights.at(-2)?.value ?? null) : null,
    plan: plan?.currentVersion
      ? {
          planId: plan.id,
          versionNo: plan.currentVersion.versionNo,
          publishedAt: plan.currentVersion.publishedAt,
          content: plan.currentVersion.content as unknown as DietPlanContent,
        }
      : null,
    nextFollowUp: due ? due.toISOString().slice(0, 10) : null,
    dropoutRisk,
  };
}

route(nutritionRouter, {
  method: 'GET',
  path: '/patients/:patientId/summary',
  summary:
    'Nutrition summary for a patient: weights (clinic and patient-reported), BMI band, waist, current plan, follow-up, dropout risk',
  action: 'nutrition.read',
  resource: ['patient', 'params.patientId'],
  params: z.strictObject({ patientId: Id }),
  response: SummaryOut,
  handler: async ({ db, actor, resource }) =>
    nutritionSummary(
      db,
      resource?.patientId as string,
      actor?.role === 'patient' ? null : (actor?.activeHospitalId ?? null),
    ),
});

route(nutritionRouter, {
  method: 'GET',
  path: '/me',
  summary: 'My diet plan, weight log and next follow-up',
  action: 'self.read',
  resource: 'self',
  response: SummaryOut,
  handler: async ({ db, actor }) => nutritionSummary(db, actor?.patientId as string, null),
});

route(nutritionRouter, {
  method: 'POST',
  path: '/me/log',
  summary: 'Log my weight (and how well I followed my plan) — shown to my clinicians as patient-reported',
  action: 'self.write',
  resource: 'self',
  body: z.strictObject({
    weightKg: z.number().min(2).max(300).optional(),
    adherence: z.number().int().min(0).max(10).optional(),
  }),
  response: z.object({ recorded: z.number().int() }),
  handler: async ({ db, actor, body }) => {
    if (body.weightKg === undefined && body.adherence === undefined)
      throw badRequest('Enter your weight or how well you followed the plan');
    const patientId = actor?.patientId as string;
    const plan = await db.nutritionDietPlan.findFirst({
      where: { patientId, currentVersionId: { not: null } },
      orderBy: { updatedAt: 'desc' },
      select: { hospitalId: true },
    });
    if (!plan) throw conflict('NO_PLAN', 'You can log once your dietitian has given you a plan');
    const now = new Date();
    const base = {
      hospitalId: plan.hospitalId,
      patientId,
      effectiveAt: now,
      provenance: 'P4_PATIENT_REPORTED' as const,
      enteredBy: actor?.userId as string,
    };
    const rows = [
      ...(body.weightKg !== undefined
        ? [
            {
              ...base,
              codeSystem: 'LOINC',
              code: WEIGHT.code,
              display: 'Weight (patient-reported)',
              valueNumeric: body.weightKg,
              unit: 'kg',
            },
          ]
        : []),
      ...(body.adherence !== undefined
        ? [
            {
              ...base,
              codeSystem: 'LOCAL',
              code: 'nutrition.adherence',
              display: 'Plan adherence (patient-reported, 0–10)',
              valueNumeric: body.adherence,
              unit: '{score}',
            },
          ]
        : []),
    ];
    const { count } = await db.clinicalObservation.createMany({ data: rows });
    return { recorded: count };
  },
});
