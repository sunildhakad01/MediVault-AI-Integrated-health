// /api/v1/physio — the Physiotherapy & Rehabilitation workspace (brief §7.5):
// - rehabilitation / exercise plans are written inside the author's PHYSIOTHERAPY encounter
//   (draft → publish); a published version is immutable, a later one needs a reason;
//   publication is blocked by an unresolved red flag and by exercises that conflict with a
//   recorded precaution unless the clinician gives a reason;
// - precautions are carried from the signed assessment to every session (banners);
// - the exercise library (generic, in code) plus the hospital's own exercises;
// - progress over sessions (pain, ROM, strength, function, gait, adherence, goals, body chart)
//   for the clinician, and the patient's home exercise programme with an adherence log (P4).
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Prisma, PrismaClient } from '@prisma/client';
import { checkDraft } from '@medivault/clinical-core/fields';
import { formById, positiveRedFlags } from '@medivault/clinical-core/forms';
import { BODY_CHART, compareCharts, type Annotation } from '@medivault/clinical-core/diagrams';
import {
  activePrecautions,
  blockingRehab,
  checkRehabPlan,
  diffRehabPlans,
  homeProgramme,
  mmtNumeric,
  precautionText,
  rehabPlanProblems,
  EXERCISE_CATEGORIES,
  EXERCISE_LIBRARY,
  EXERCISE_REGIONS,
  JOINTS,
  LIBRARY_REVIEW_STATUS,
  LOAD_TAGS,
  MODALITIES,
  RED_FLAG_DECISIONS,
  type Joint,
  type PrecautionRecord,
  type RedFlagDecision,
  type RedFlagState,
  type RehabPlanContent,
} from '@medivault/clinical-core/physio';
import { guardedRouter } from '../../platform/http/policy.ts';
import { DateOnly, Id, Iso, IsoOpt, route } from '../../platform/http/route.ts';
import { AppError, badRequest, conflict, notFound } from '../../platform/http/errors.ts';
import type { ActorContext } from '../../platform/authz/engine.ts';
import { canonicalJSON } from '../../platform/audit/chain.ts';
import { notifyUser } from '../../platform/outbox/outbox.ts';
import { queueRender } from '../documents/render.ts';
import { activeStored, asRecord, checklistOf } from './precautions.ts';

export const physioRouter = guardedRouter('backend/src/modules/physio/routes.ts');

type Db = PrismaClient | Prisma.TransactionClient;
const DAY = 86_400_000;
const today = () => new Date().toISOString().slice(0, 10);

// ── plan content (strict input; semantic checks are rehabPlanProblems) ────────

const Exercise = z.strictObject({
  libraryKey: z.string().max(60).optional(),
  customId: z.uuid().optional(),
  name: z.string().trim().min(1).max(120),
  region: z.enum(EXERCISE_REGIONS),
  category: z.enum(EXERCISE_CATEGORIES),
  tags: z.array(z.enum(LOAD_TAGS)).max(LOAD_TAGS.length),
  sets: z.number().int().min(1).max(20).optional(),
  reps: z.number().int().min(1).max(200).optional(),
  holdS: z.number().int().min(1).max(600).optional(),
  perDay: z.number().int().min(1).max(10).optional(),
  daysPerWeek: z.number().int().min(1).max(7).optional(),
  durationMin: z.number().int().min(1).max(240).optional(),
  rpe: z.number().int().min(0).max(10).optional(),
  loadKg: z.number().min(0).max(300).optional(),
  progression: z.string().trim().min(1).max(300).optional(),
  precautions: z.string().trim().min(1).max(300).optional(),
  setting: z.enum(['HOME', 'SUPERVISED']),
  instructions: z.string().trim().min(1).max(1000).optional(),
  conflictReason: z.string().trim().min(1).max(500).optional(),
});
export const RehabContent = z.strictObject({
  goals: z.array(z.string().trim().min(1).max(300)).max(10),
  exercises: z.array(Exercise).max(40),
  manualTherapy: z.string().trim().min(1).max(1000).optional(),
  modalities: z
    .array(
      z.strictObject({
        type: z.enum(MODALITIES),
        region: z.string().trim().min(1).max(100).optional(),
        parameters: z.string().trim().min(1).max(300),
        durationMin: z.number().int().min(1).max(120).optional(),
        sessionsPerWeek: z.number().int().min(1).max(14).optional(),
      }),
    )
    .max(10),
  education: z.string().trim().min(1).max(1000).optional(),
  reviewDate: DateOnly.optional(),
});

const Finding = z.object({
  code: z.string(),
  severity: z.enum(['BLOCK', 'WARN']),
  message: z.string(),
  exerciseIndex: z.number().int().optional(),
  precaution: z.string().optional(),
});
const PrecautionOut = z.object({
  type: z.string(),
  text: z.string(),
  until: z.string().nullable(),
  region: z.string().nullable(),
  side: z.string().nullable(),
});
const Basis = z.object({
  precautions: z.array(PrecautionOut),
  /** Where the precautions come from: this encounter's checklist or the signed record. */
  precautionSource: z.enum(['encounter', 'record']),
  redFlags: z.object({
    positive: z.array(z.string()),
    decision: z.string().nullable(),
    rationale: z.string().nullable(),
  }),
});
const VersionOut = z.object({
  id: z.string(),
  planId: z.string(),
  versionNo: z.number().int(),
  status: z.enum(['DRAFT', 'PUBLISHED', 'SUPERSEDED']),
  encounterId: z.string().nullable(),
  authorName: z.string(),
  reasonForChange: z.string().nullable(),
  content: RehabContent,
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
} as const satisfies Prisma.PhysioRehabPlanVersionSelect;
const versionView = ({
  author,
  content,
  ...v
}: Prisma.PhysioRehabPlanVersionGetPayload<{ select: typeof versionSelect }>) => ({
  ...v,
  authorName: author.fullName,
  content: content as unknown as RehabPlanContent,
});
const precautionOut = (p: PrecautionRecord) => ({
  type: p.type,
  text: precautionText(p),
  until: p.until ?? null,
  region: p.region ?? null,
  side: p.side ?? null,
});

// ── facts behind the checks ──────────────────────────────────────────────────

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
  if (e.workspace !== 'PHYSIOTHERAPY')
    throw conflict('NOT_PHYSIOTHERAPY', 'Exercise plans are written in a physiotherapy encounter');
  return e;
}
type Enc = Awaited<ReturnType<typeof encounterFor>>;

const redFlagsOf = (values: Readonly<Record<string, unknown>>): RedFlagState => {
  const d = values['physio.redFlagDecision'];
  const r = values['physio.redFlagRationale'];
  return {
    positive: positiveRedFlags(values),
    decision: RED_FLAG_DECISIONS.includes(d as RedFlagDecision) ? (d as RedFlagDecision) : null,
    rationale: typeof r === 'string' ? r : null,
  };
};
const answeredRedFlags = (values: Readonly<Record<string, unknown>>) =>
  Object.keys(values).some((k) => k.startsWith('physio.redFlag.'));

/** Latest signed physio section of a patient at a hospital (by encounter, newest version). */
async function latestSection(db: Db, patientId: string, hospitalId: string, sectionKey: string) {
  const s = await db.encounterSection.findFirst({
    where: { patientId, hospitalId, sectionKey, encounter: { workspace: 'PHYSIOTHERAPY', status: 'SIGNED' } },
    orderBy: [{ encounter: { createdAt: 'desc' } }, { createdAt: 'desc' }],
    select: { content: true },
  });
  return (s?.content ?? null) as Record<string, unknown> | null;
}

/** What the checks see: this encounter's checklist and red flags, or else the signed record's. */
async function planBasis(db: Db, e: Enc): Promise<z.infer<typeof Basis> & { records: PrecautionRecord[] }> {
  const form = formById(e.formDefinitionId, e.formDefinitionVersion);
  if (!form)
    throw new AppError(500, 'FORM_UNKNOWN', 'This encounter was captured with a form this server does not know');
  const values = checkDraft(form, (e.draft ?? {}) as Record<string, unknown>).values;
  const own = checklistOf(values);
  const records = own
    ? own.map((r) => asRecord(r))
    : (await activeStored(db, e.patientId, e.hospitalId)).map((p) => asRecord(p));
  const flags = answeredRedFlags(values)
    ? redFlagsOf(values)
    : redFlagsOf((await latestSection(db, e.patientId, e.hospitalId, 'safety')) ?? {});
  const active = activePrecautions(records, today());
  return {
    records: active,
    precautions: active.map(precautionOut),
    precautionSource: own ? 'encounter' : 'record',
    redFlags: { positive: flags.positive, decision: flags.decision, rationale: flags.rationale ?? null },
  };
}

const findingsFor = (content: RehabPlanContent, b: Awaited<ReturnType<typeof planBasis>>) =>
  checkRehabPlan(content, {
    precautions: b.records,
    redFlags: {
      positive: b.redFlags.positive as RedFlagState['positive'],
      decision: b.redFlags.decision as RedFlagDecision | null,
      rationale: b.redFlags.rationale,
    },
    today: today(),
  });

const planState = async (db: Db, hospitalId: string, patientId: string) =>
  db.physioRehabPlan.findUnique({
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

async function editorView(db: Db, e: Enc) {
  const plan = await planState(db, e.hospitalId, e.patientId);
  const draft = plan?.versions.find((v) => v.status === 'DRAFT') ?? null;
  const current = plan?.versions.find((v) => v.id === plan.currentVersionId) ?? null;
  const { records, ...basis } = await planBasis(db, e);
  const content = (draft?.content ?? null) as unknown as RehabPlanContent | null;
  return {
    planId: plan?.id ?? null,
    draft: draft ? versionView(draft) : null,
    current: current ? versionView(current) : null,
    basis,
    findings: content ? findingsFor(content, { records, ...basis }) : [],
    problems: content ? rehabPlanProblems(content) : [],
  };
}

const newPlan = (db: Db, e: Enc, userId: string) =>
  db.physioRehabPlan.create({
    data: { hospitalId: e.hospitalId, patientId: e.patientId, createdBy: userId },
    select: { id: true, currentVersionId: true, versions: { select: versionSelect } },
  });
const STALE = 'This plan changed in another window. Reload to continue.';

// ── clinician: the plan inside a physiotherapy encounter ─────────────────────

const EncounterParams = z.strictObject({ encounterId: z.uuid() });

route(physioRouter, {
  method: 'GET',
  path: '/encounters/:encounterId/plan',
  summary: 'The exercise plan being written in my physiotherapy encounter, the current plan, precautions and findings',
  action: 'physio.plan.write',
  resource: ['encounter', 'params.encounterId'],
  params: EncounterParams,
  response: EditorOut,
  handler: async ({ db, actor, params }) => editorView(db, await encounterFor(db, params.encounterId, actor)),
});

route(physioRouter, {
  method: 'PUT',
  path: '/encounters/:encounterId/plan',
  summary: 'Save the exercise plan draft (starts one from the current plan when there is none)',
  action: 'physio.plan.write',
  resource: ['encounter', 'params.encounterId'],
  params: EncounterParams,
  body: z.strictObject({ version: z.number().int().min(1).optional(), content: RehabContent }),
  status: 200,
  response: EditorOut,
  handler: async ({ db, actor, params, body }) => {
    const e = await encounterFor(db, params.encounterId, actor);
    const a = actor as ActorContext;
    const plan = (await planState(db, e.hospitalId, e.patientId)) ?? (await newPlan(db, e, a.userId));
    const draft = plan.versions.find((v) => v.status === 'DRAFT');
    if (draft) {
      if (body.version !== draft.version) throw conflict('VERSION_CONFLICT', STALE, { currentVersion: draft.version });
      const { count } = await db.physioRehabPlanVersion.updateMany({
        where: { id: draft.id, version: draft.version, status: 'DRAFT' },
        data: { content: body.content as Prisma.InputJsonValue, encounterId: e.id, version: { increment: 1 } },
      });
      if (!count) throw conflict('VERSION_CONFLICT', STALE);
    } else {
      await db.physioRehabPlanVersion.create({
        data: {
          planId: plan.id,
          hospitalId: e.hospitalId,
          patientId: e.patientId,
          versionNo: plan.versions.reduce((n, v) => Math.max(n, v.versionNo), 0) + 1,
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

route(physioRouter, {
  method: 'POST',
  path: '/encounters/:encounterId/plan/publish',
  summary:
    'Publish the draft as the patient’s current exercise plan (red-flag and precaution checks; a reason for every version after the first)',
  action: 'physio.plan.write',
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
    if (draft.version !== body.version) throw conflict('VERSION_CONFLICT', STALE);
    const content = draft.content as unknown as RehabPlanContent;
    const problems = rehabPlanProblems(content);
    if (problems.length) throw new AppError(422, 'PLAN_INVALID', problems[0] as string, { problems });
    const { records, ...basis } = await planBasis(db, e);
    const findings = findingsFor(content, { records, ...basis });
    const blocked = blockingRehab(findings);
    if (blocked.length)
      throw new AppError(422, 'PLAN_UNSAFE', blocked[0]?.message ?? 'This plan cannot be published', {
        findings: blocked,
      });
    if (draft.versionNo > 1 && !body.reasonForChange)
      throw badRequest('Say why the plan changed (at least 10 characters)');
    const reason = draft.versionNo > 1 ? (body.reasonForChange as string) : null;
    const safety = { basis, findings, checkedAt: new Date().toISOString() };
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
      await db.physioRehabPlanVersion.update({ where: { id: plan.currentVersionId }, data: { status: 'SUPERSEDED' } });
    const { count } = await db.physioRehabPlanVersion.updateMany({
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
    if (!count) throw conflict('VERSION_CONFLICT', STALE);
    await db.physioRehabPlan.update({
      where: { id: plan.id },
      data: { currentVersionId: draft.id, version: { increment: 1 } },
    });
    await queueRender(db, { kind: 'REHAB_PLAN', sourceId: plan.id, sourceVersion: draft.versionNo }, e.hospitalId);
    const patient = await db.patient.findUniqueOrThrow({ where: { id: e.patientId }, select: { userId: true } });
    if (patient.userId)
      await notifyUser(
        db,
        {
          userId: patient.userId,
          type: 'exercise_plan',
          title: 'Your exercise plan',
          message: `Your exercise plan (version ${draft.versionNo}) is ready to view.`,
          metadata: { planId: plan.id, versionNo: draft.versionNo },
        },
        e.hospitalId,
      );
    return editorView(db, e);
  },
});

// ── exercise library: generic (code) + the hospital's own ────────────────────

const LibraryOut = z.object({
  reviewStatus: z.string(),
  exercises: z.array(
    z.object({
      libraryKey: z.string().nullable(),
      customId: z.string().nullable(),
      name: z.string(),
      region: z.string(),
      category: z.string(),
      tags: z.array(z.string()),
      dosage: z.record(z.string(), z.number()),
      instructions: z.string(),
    }),
  ),
});

route(physioRouter, {
  method: 'GET',
  path: '/exercises',
  summary: 'The exercise library: generic exercises (pending clinical review) and my hospital’s own',
  action: 'physio.exercises',
  resource: 'tenant',
  response: LibraryOut,
  handler: async ({ db, actor }) => {
    const own = await db.physioExercise.findMany({
      where: { hospitalId: actor?.activeHospitalId as string, archivedAt: null },
      orderBy: { name: 'asc' },
      select: { id: true, name: true, region: true, category: true, tags: true, dosage: true, instructions: true },
    });
    return {
      reviewStatus: LIBRARY_REVIEW_STATUS,
      exercises: [
        ...EXERCISE_LIBRARY.map((x) => ({
          libraryKey: x.key,
          customId: null,
          name: x.name,
          region: x.region,
          category: x.category,
          tags: [...x.tags],
          dosage: { ...x.dosage },
          instructions: x.instructions,
        })),
        ...own.map(({ id, dosage, ...x }) => ({
          libraryKey: null,
          customId: id,
          ...x,
          dosage: dosage as Record<string, number>,
        })),
      ],
    };
  },
});

route(physioRouter, {
  method: 'POST',
  path: '/exercises',
  summary: 'Add an exercise to my hospital’s library',
  action: 'physio.exercises',
  resource: 'tenant',
  body: z.strictObject({
    name: z.string().trim().min(3).max(120),
    region: z.enum(EXERCISE_REGIONS),
    category: z.enum(EXERCISE_CATEGORIES),
    tags: z.array(z.enum(LOAD_TAGS)).max(LOAD_TAGS.length),
    dosage: z
      .strictObject({
        sets: z.number().int().min(1).max(20).optional(),
        reps: z.number().int().min(1).max(200).optional(),
        holdS: z.number().int().min(1).max(600).optional(),
        perDay: z.number().int().min(1).max(10).optional(),
        daysPerWeek: z.number().int().min(1).max(7).optional(),
        durationMin: z.number().int().min(1).max(240).optional(),
      })
      .refine((d) => d.reps !== undefined || d.holdS !== undefined || d.durationMin !== undefined, {
        message: 'Give repetitions, a hold time or a duration',
      }),
    instructions: z.string().trim().min(10).max(1000),
  }),
  response: z.object({ id: z.string(), name: z.string() }),
  handler: ({ db, actor, body }) =>
    db.physioExercise.create({
      data: {
        ...body,
        hospitalId: actor?.activeHospitalId as string,
        createdBy: actor?.userId as string,
        dosage: body.dosage as Prisma.InputJsonValue,
      },
      select: { id: true, name: true },
    }),
});

// ── versions (clinicians with consent; the patient their own) ───────────────

route(physioRouter, {
  method: 'GET',
  path: '/plans/:planId/versions',
  summary: 'Published versions of an exercise plan',
  action: 'physio.read',
  resource: ['rehab_plan', 'params.planId'],
  params: z.strictObject({ planId: z.uuid() }),
  response: z.array(VersionOut.omit({ content: true })),
  handler: async ({ db, params }) => {
    const rows = await db.physioRehabPlanVersion.findMany({
      where: { planId: params.planId, status: { in: ['PUBLISHED', 'SUPERSEDED'] } },
      orderBy: { versionNo: 'asc' },
      // The list carries no plan content (one version is read in full on its own).
      select: { ...versionSelect, content: false },
    });
    return rows.map(({ author, ...r }) => ({ ...r, authorName: author.fullName }));
  },
});

route(physioRouter, {
  method: 'GET',
  path: '/plans/:planId/versions/:versionNo',
  summary: 'One published version of an exercise plan, with its changes from the version before',
  action: 'physio.read',
  resource: ['rehab_plan', 'params.planId'],
  params: z.strictObject({ planId: z.uuid(), versionNo: z.coerce.number().int().min(1).max(10_000) }),
  response: VersionOut.extend({
    changes: z.array(
      z.object({
        path: z.string(),
        label: z.string(),
        kind: z.enum(['added', 'removed', 'changed']),
        before: z.unknown(),
        after: z.unknown(),
      }),
    ),
  }),
  handler: async ({ db, params }) => {
    const rows = await db.physioRehabPlanVersion.findMany({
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
      changes: diffRehabPlans(
        before ? (before.content as unknown as RehabPlanContent) : null,
        v.content as unknown as RehabPlanContent,
      ),
    };
  },
});

// ── progress: the clinician's dashboard and the patient's own view ──────────

const Point = z.object({ at: Iso, value: z.number(), source: z.enum(['clinic', 'patient-reported']) });
const MEASURES: ReadonlyArray<{ code: string; label: string; unit: string }> = [
  { code: '72514-3', label: 'Pain now (NPRS)', unit: '/10' },
  { code: 'physio.painWorst', label: 'Worst pain, 24 h (NPRS)', unit: '/10' },
  { code: 'physio.gaitSpeed', label: 'Gait speed (10MWT)', unit: 'm/s' },
  { code: 'physio.sixMwt', label: '6-minute walk', unit: 'm' },
  { code: 'physio.tug', label: 'Timed Up and Go', unit: 's' },
  { code: 'physio.berg', label: 'Berg Balance', unit: '/56' },
  { code: 'physio.sts30', label: '30-s sit-to-stand', unit: 'reps' },
  { code: 'physio.lefs', label: 'LEFS', unit: '/80' },
  { code: 'physio.barthel', label: 'Barthel Index', unit: '/100' },
  { code: 'physio.koosAdl', label: 'KOOS ADL', unit: '/100' },
  { code: 'physio.hoosAdl', label: 'HOOS ADL', unit: '/100' },
  { code: 'physio.adherence', label: 'Home programme adherence (clinician)', unit: '%' },
  { code: 'physio.hepAdherence', label: 'Home programme adherence (patient log)', unit: '%' },
];
const SummaryOut = z.object({
  precautions: z.array(PrecautionOut),
  redFlags: z.object({ positive: z.array(z.string()), decision: z.string().nullable() }),
  plan: z
    .object({ planId: z.string(), versionNo: z.number().int(), publishedAt: IsoOpt, content: RehabContent })
    .nullable(),
  measures: z.array(z.object({ code: z.string(), label: z.string(), unit: z.string(), points: z.array(Point) })),
  rom: z.array(
    z.object({
      key: z.string(),
      label: z.string(),
      points: z.array(z.object({ at: Iso, active: z.number(), passive: z.number().nullable() })),
    }),
  ),
  strength: z.array(
    z.object({
      key: z.string(),
      label: z.string(),
      points: z.array(z.object({ at: Iso, grade: z.string(), value: z.number() })),
    }),
  ),
  psfs: z.array(z.object({ at: Iso, average: z.number() })),
  goals: z.array(z.object({ goal: z.string(), targetDate: z.string().nullable(), status: z.string().nullable() })),
  chart: z.object({
    from: IsoOpt,
    to: IsoOpt,
    changes: z.array(
      z.object({
        site: z.string(),
        finding: z.string(),
        kind: z.enum(['added', 'removed', 'changed', 'unchanged']),
        before: z.number().nullable(),
        after: z.number().nullable(),
      }),
    ),
  }),
  nextFollowUp: z.string().nullable(),
  dropoutRisk: z.boolean(),
  sessions: z.number().int(),
});

const words = (s: string) => s.replace(/_/g, ' ');
interface Snapshot {
  at: Date;
  content: Record<string, unknown>;
}

/** The latest signed version's sections per physio encounter, oldest encounter first. */
async function snapshots(db: Db, patientId: string, hospitalId: string | null, sectionKey: string) {
  const rows = await db.encounterSection.findMany({
    where: {
      patientId,
      ...(hospitalId && { hospitalId }),
      sectionKey,
      encounter: { workspace: 'PHYSIOTHERAPY', status: 'SIGNED' },
    },
    select: {
      encounterId: true,
      content: true,
      encounter: { select: { createdAt: true } },
      recordVersion: { select: { versionNo: true } },
    },
    take: 500,
  });
  const latest = new Map<string, (typeof rows)[number]>();
  for (const r of rows) {
    const cur = latest.get(r.encounterId);
    if (!cur || (r.recordVersion?.versionNo ?? 0) > (cur.recordVersion?.versionNo ?? 0)) latest.set(r.encounterId, r);
  }
  return [...latest.values()]
    .map((r): Snapshot => ({ at: r.encounter.createdAt, content: r.content as Record<string, unknown> }))
    .sort((a, b) => a.at.getTime() - b.at.getTime());
}

async function physioSummary(db: Db, patientId: string, hospitalId: string | null) {
  const [obs, plan, follow, lastEncounter, stored, exam, intake, pain, outcomes, safety, sessions] = await Promise.all([
    db.clinicalObservation.findMany({
      where: {
        patientId,
        ...(hospitalId && { hospitalId }),
        OR: [
          { recordVersionId: { not: null }, encounter: { workspace: 'PHYSIOTHERAPY' } },
          { provenance: 'P4_PATIENT_REPORTED' },
        ],
        code: { in: MEASURES.map((m) => m.code) },
      },
      orderBy: [{ effectiveAt: 'asc' }, { createdAt: 'asc' }],
      take: 2000,
      select: { code: true, valueNumeric: true, effectiveAt: true, provenance: true, encounterId: true },
    }),
    db.physioRehabPlan.findFirst({
      where: { patientId, ...(hospitalId && { hospitalId }), currentVersionId: { not: null } },
      orderBy: { updatedAt: 'desc' },
      select: { id: true, currentVersion: { select: { versionNo: true, publishedAt: true, content: true } } },
    }),
    db.followUp.findFirst({
      where: { patientId, workspace: 'PHYSIOTHERAPY', status: { in: ['PLANNED', 'BOOKED'] } },
      orderBy: { dueDate: 'asc' },
      select: { dueDate: true },
    }),
    db.encounter.findFirst({
      where: { patientId, workspace: 'PHYSIOTHERAPY', status: 'SIGNED' },
      orderBy: { signedAt: 'desc' },
      select: { signedAt: true },
    }),
    db.physioPrecaution.findMany({
      where: { patientId, ...(hospitalId && { hospitalId }), endedAt: null },
      orderBy: { recordedAt: 'asc' },
      select: {
        type: true,
        weightBearing: true,
        weightBearingPct: true,
        region: true,
        side: true,
        details: true,
        until: true,
      },
    }),
    snapshots(db, patientId, hospitalId, 'examination'),
    snapshots(db, patientId, hospitalId, 'intake'),
    snapshots(db, patientId, hospitalId, 'pain'),
    snapshots(db, patientId, hospitalId, 'outcomes'),
    snapshots(db, patientId, hospitalId, 'safety'),
    db.encounter.count({ where: { patientId, workspace: 'PHYSIOTHERAPY', status: 'SIGNED' } }),
  ]);

  // Numeric measures: one point per encounter (its latest signed version) and every patient log.
  const seen = new Set<string>();
  const points = new Map<string, z.input<typeof Point>[]>();
  for (const o of [...obs].reverse()) {
    if (o.valueNumeric === null) continue;
    if (o.encounterId) {
      const k = `${o.encounterId}|${o.code}`;
      if (seen.has(k)) continue;
      seen.add(k);
    }
    const list = points.get(o.code) ?? [];
    list.unshift({
      at: o.effectiveAt,
      value: Number(o.valueNumeric),
      source: o.provenance === 'P4_PATIENT_REPORTED' ? 'patient-reported' : 'clinic',
    });
    points.set(o.code, list);
  }
  const measures = MEASURES.map((m) => ({ ...m, points: points.get(m.code) ?? [] })).filter((m) => m.points.length);

  // ROM and strength over sessions, per joint / movement / side and muscle group / side.
  const rom = new Map<string, { label: string; points: Array<{ at: Date; active: number; passive: number | null }> }>();
  const strength = new Map<string, { label: string; points: Array<{ at: Date; grade: string; value: number }> }>();
  for (const s of exam) {
    for (const r of (s.content['physio.rom'] as Array<Record<string, unknown>> | undefined) ?? []) {
      const key = `${r.joint}|${r.movement}|${r.side ?? ''}`;
      const joint = JOINTS[r.joint as Joint]?.label ?? String(r.joint);
      const label = `${joint} ${words(String(r.movement))}${r.side ? ` (${String(r.side).toLowerCase()})` : ''}`;
      const e = rom.get(key) ?? { label, points: [] };
      e.points.push({ at: s.at, active: Number(r.active), passive: typeof r.passive === 'number' ? r.passive : null });
      rom.set(key, e);
    }
    for (const r of (s.content['physio.mmt'] as Array<Record<string, unknown>> | undefined) ?? []) {
      const value = mmtNumeric(String(r.grade));
      if (value === null) continue;
      const key = `${r.group}|${r.side ?? ''}`;
      const label = `${words(String(r.group))}${r.side ? ` (${String(r.side).toLowerCase()})` : ''}`;
      const e = strength.get(key) ?? { label: label.charAt(0).toUpperCase() + label.slice(1), points: [] };
      e.points.push({ at: s.at, grade: String(r.grade), value: Math.round(value * 100) / 100 });
      strength.set(key, e);
    }
  }
  const psfs = outcomes
    .map((s) => {
      const rows = (s.content['physio.psfs'] as Array<{ score: number }> | undefined) ?? [];
      return rows.length
        ? { at: s.at, average: Math.round((rows.reduce((n, r) => n + r.score, 0) / rows.length) * 10) / 10 }
        : null;
    })
    .filter((x): x is { at: Date; average: number } => x !== null);
  const goalRows = ([...intake].reverse().find((s) => Array.isArray(s.content['physio.goals']))?.content[
    'physio.goals'
  ] ?? []) as Array<{ goal: string; targetDate?: string; status?: string }>;

  // Body chart: the first and the latest charted encounters.
  const charts = pain.filter((s) => Array.isArray(s.content['physio.bodyChart']));
  const first = charts[0];
  const last = charts.length > 1 ? charts.at(-1) : undefined;
  const changes = first
    ? compareCharts(
        BODY_CHART,
        first.content['physio.bodyChart'] as Annotation[],
        (last ?? first).content['physio.bodyChart'] as Annotation[],
      ).map((c) => ({ site: c.site, finding: c.finding, kind: c.kind, before: c.before, after: c.after }))
    : [];

  const flags = redFlagsOf(safety.at(-1)?.content ?? {});
  const due = follow?.dueDate ?? null;
  const dropoutRisk =
    !!due && due.getTime() < Date.now() - DAY && !(lastEncounter?.signedAt && lastEncounter.signedAt >= due);
  return {
    precautions: activePrecautions(stored.map(asRecord), today()).map(precautionOut),
    redFlags: { positive: flags.positive, decision: flags.decision },
    plan: plan?.currentVersion
      ? {
          planId: plan.id,
          versionNo: plan.currentVersion.versionNo,
          publishedAt: plan.currentVersion.publishedAt,
          content: plan.currentVersion.content as unknown as RehabPlanContent,
        }
      : null,
    measures,
    rom: [...rom.entries()].map(([key, v]) => ({ key, ...v })),
    strength: [...strength.entries()].map(([key, v]) => ({ key, ...v })),
    psfs,
    goals: goalRows.map((g) => ({ goal: g.goal, targetDate: g.targetDate ?? null, status: g.status ?? null })),
    chart: { from: first?.at ?? null, to: (last ?? first)?.at ?? null, changes },
    nextFollowUp: due ? due.toISOString().slice(0, 10) : null,
    dropoutRisk,
    sessions,
  };
}

route(physioRouter, {
  method: 'GET',
  path: '/patients/:patientId/summary',
  summary:
    'Rehabilitation progress for a patient: precautions, red flags, current plan, pain/ROM/strength/function trends, adherence (clinic and patient-reported), goals, body-chart change, follow-up and dropout risk',
  action: 'physio.read',
  resource: ['patient', 'params.patientId'],
  params: z.strictObject({ patientId: Id }),
  response: SummaryOut,
  handler: async ({ db, actor, resource }) =>
    physioSummary(
      db,
      resource?.patientId as string,
      actor?.role === 'patient' ? null : (actor?.activeHospitalId ?? null),
    ),
});

// ── the patient: home exercise programme and adherence log (P4) ──────────────

const MeOut = z.object({
  plan: z
    .object({
      planId: z.string(),
      versionNo: z.number().int(),
      publishedAt: IsoOpt,
      goals: z.array(z.string()),
      home: z.array(Exercise),
      education: z.string().nullable(),
      reviewDate: z.string().nullable(),
    })
    .nullable(),
  precautions: z.array(PrecautionOut),
  /** Exercises (indexes into `home`) already ticked today. */
  doneToday: z.array(z.number().int()),
  adherence: z.array(Point),
  nextFollowUp: z.string().nullable(),
});

const HEP = 'physio.hepAdherence';
const istToday = () => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);
const atNoonIst = (date: string) => new Date(`${date}T06:30:00Z`);

async function currentPlan(db: Db, patientId: string) {
  return db.physioRehabPlan.findFirst({
    where: { patientId, currentVersionId: { not: null } },
    orderBy: { updatedAt: 'desc' },
    select: {
      id: true,
      hospitalId: true,
      currentVersion: { select: { versionNo: true, publishedAt: true, content: true } },
    },
  });
}

route(physioRouter, {
  method: 'GET',
  path: '/me',
  summary: 'My home exercise programme, precautions, adherence log and next visit',
  action: 'self.read',
  resource: 'self',
  response: MeOut,
  handler: async ({ db, actor }) => {
    const patientId = actor?.patientId as string;
    const [plan, stored, log, follow] = await Promise.all([
      currentPlan(db, patientId),
      db.physioPrecaution.findMany({
        where: { patientId, endedAt: null },
        orderBy: { recordedAt: 'asc' },
        select: {
          type: true,
          weightBearing: true,
          weightBearingPct: true,
          region: true,
          side: true,
          details: true,
          until: true,
        },
      }),
      db.clinicalObservation.findMany({
        where: { patientId, code: HEP, provenance: 'P4_PATIENT_REPORTED' },
        orderBy: [{ effectiveAt: 'asc' }, { createdAt: 'asc' }],
        take: 400,
        select: { effectiveAt: true, valueNumeric: true, valueText: true },
      }),
      db.followUp.findFirst({
        where: { patientId, workspace: 'PHYSIOTHERAPY', status: { in: ['PLANNED', 'BOOKED'] } },
        orderBy: { dueDate: 'asc' },
        select: { dueDate: true },
      }),
    ]);
    const v = plan?.currentVersion;
    const content = v?.content as unknown as RehabPlanContent | undefined;
    // The latest log of today for the current version restores the ticks.
    const todays = [...log].reverse().find((o) => o.effectiveAt.toISOString() === atNoonIst(istToday()).toISOString());
    const [ver, idx] = (todays?.valueText ?? '').split(':');
    const doneToday =
      v && ver === `v${v.versionNo}` && idx
        ? idx
            .split(',')
            .map(Number)
            .filter((n) => Number.isInteger(n))
        : [];
    // One point per day: the latest entry of that day.
    const byDay = new Map<string, z.input<typeof Point>>();
    for (const o of log)
      if (o.valueNumeric !== null)
        byDay.set(o.effectiveAt.toISOString(), {
          at: o.effectiveAt,
          value: Number(o.valueNumeric),
          source: 'patient-reported',
        });
    return {
      plan:
        plan && v && content
          ? {
              planId: plan.id,
              versionNo: v.versionNo,
              publishedAt: v.publishedAt,
              goals: content.goals,
              home: homeProgramme(content),
              education: content.education ?? null,
              reviewDate: content.reviewDate ?? null,
            }
          : null,
      precautions: activePrecautions(stored.map(asRecord), today()).map(precautionOut),
      doneToday,
      adherence: [...byDay.values()],
      nextFollowUp: follow?.dueDate ? follow.dueDate.toISOString().slice(0, 10) : null,
    };
  },
});

route(physioRouter, {
  method: 'POST',
  path: '/me/log',
  summary: 'Tick the home exercises I did on a day — shown to my physiotherapist as patient-reported adherence',
  action: 'self.write',
  resource: 'self',
  body: z.strictObject({ date: DateOnly.optional(), done: z.array(z.number().int().min(0).max(39)).max(40) }),
  response: z.object({ adherencePct: z.number().int(), done: z.number().int(), of: z.number().int() }),
  handler: async ({ db, actor, body }) => {
    const patientId = actor?.patientId as string;
    const plan = await currentPlan(db, patientId);
    const v = plan?.currentVersion;
    if (!plan || !v) throw conflict('NO_PLAN', 'You can log once your physiotherapist has given you a plan');
    const home = homeProgramme(v.content as unknown as RehabPlanContent);
    if (!home.length) throw conflict('NO_HOME_PROGRAMME', 'Your plan has no home exercises to log');
    const date = body.date ?? istToday();
    const days = (Date.parse(istToday()) - Date.parse(date)) / DAY;
    if (days < 0 || days > 7) throw badRequest('Log today or one of the last 7 days');
    const done = [...new Set(body.done)].sort((a, b) => a - b);
    if (done.some((i) => i >= home.length)) throw badRequest('That exercise is not in your home programme');
    const adherencePct = Math.round((done.length / home.length) * 100);
    await db.clinicalObservation.create({
      data: {
        hospitalId: plan.hospitalId,
        patientId,
        codeSystem: 'LOCAL',
        code: HEP,
        display: 'Home exercise programme done (patient-reported)',
        valueNumeric: adherencePct,
        valueText: `v${v.versionNo}:${done.join(',')}`,
        unit: '%',
        effectiveAt: atNoonIst(date),
        provenance: 'P4_PATIENT_REPORTED',
        enteredBy: actor?.userId as string,
      },
    });
    return { adherencePct, done: done.length, of: home.length };
  },
});
