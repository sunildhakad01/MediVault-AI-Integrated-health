// /api/v1/dental — the Dentistry workspace (brief §7.3):
// - the odontogram is the record: one version per encounter (N+1 starts from N, never edits
//   it), validated by clinical-core, frozen once its encounter is signed; versions are compared
//   tooth by tooth;
// - the periodontal chart of the visit with its summary (CAL, BOP %, plaque %, sextants) and the
//   suggested 2017 AAP/EFP stage and grade (P2 suggestions — the clinician records the diagnosis);
// - procedures with the local-anaesthetic hard stop: the visit's total of each agent against
//   min(mg/kg × weight, absolute max) from §8.4, agents combined; above the maximum nothing is
//   saved (no override); a current weight is required;
// - the clinician's summary and the patient's plan (planned items by tooth, Dental Rx, follow-up).
import { z } from 'zod';
import type { Prisma, PrismaClient } from '@prisma/client';
import {
  carryForward,
  diffOdontograms,
  itemText,
  laVisitCheck,
  odontogramProblems,
  perioProblems,
  perioSummary,
  plannedItems,
  procedureProblems,
  procedureText,
  LA_TECHNIQUES,
  PROCEDURE_TYPES,
  SURFACES,
  type LaRecord,
  type OdontogramContent,
  type PerioChart,
  type ProcedureRecord,
} from '@medivault/clinical-core/dental';
import {
  age,
  LA_LIMITS,
  perioGradeSuggestion,
  perioStageSuggestion,
  PERIO_GRADE_SUGGESTION,
  PERIO_STAGE_SUGGESTION,
} from '@medivault/clinical-core/calc';
import { guardedRouter } from '../../platform/http/policy.ts';
import { Id, Iso, IsoOpt, route } from '../../platform/http/route.ts';
import { AppError, badRequest, conflict, notFound } from '../../platform/http/errors.ts';
import type { ActorContext } from '../../platform/authz/engine.ts';

export const dentalRouter = guardedRouter('backend/src/modules/dental/routes.ts');

type Db = PrismaClient | Prisma.TransactionClient;
const DAY = 86_400_000;
const STALE = 'This record changed in another window. Reload to continue.';

// ── facts ────────────────────────────────────────────────────────────────────

async function encounterFor(db: Db, encounterId: string, actor: ActorContext | null, open = true) {
  const e = await db.encounter.findUnique({
    where: { id: encounterId },
    select: {
      id: true,
      hospitalId: true,
      patientId: true,
      clinicianId: true,
      workspace: true,
      status: true,
      draft: true,
      clinician: { select: { fullName: true } },
    },
  });
  if (!e || e.clinicianId !== actor?.doctorId) throw notFound('Encounter');
  if (e.workspace !== 'DENTISTRY') throw conflict('NOT_DENTISTRY', 'This is recorded in a dental encounter');
  if (open && e.status === 'SIGNED') throw conflict('ENCOUNTER_SIGNED', 'This encounter is signed');
  return e;
}
type Enc = Awaited<ReturnType<typeof encounterFor>>;
const valuesOf = (e: { draft: unknown }) => (e.draft ?? {}) as Record<string, unknown>;

/**
 * The weight the local-anaesthetic limit uses: this visit's, else a signed one that is still
 * current (90 days; 30 under five years). Null means it has to be captured now.
 */
export async function currentWeight(db: Db, e: { patientId: string; draft: unknown }) {
  const typed = valuesOf(e)['vitals.weight'];
  if (typeof typed === 'number') return { kg: typed, source: 'this visit' as const };
  const [p, w] = await Promise.all([
    db.patient.findUniqueOrThrow({ where: { id: e.patientId }, select: { dob: true } }),
    db.clinicalObservation.findFirst({
      where: { patientId: e.patientId, codeSystem: 'LOINC', code: '29463-7', recordVersionId: { not: null } },
      orderBy: { effectiveAt: 'desc' },
      select: { valueNumeric: true, effectiveAt: true },
    }),
  ]);
  const years = p.dob ? age(p.dob.toISOString().slice(0, 10), new Date().toISOString().slice(0, 10)) : null;
  const windowDays = years?.ok && years.value.years < 5 ? 30 : 90;
  if (w?.valueNumeric != null && Date.now() - w.effectiveAt.getTime() <= windowDays * DAY)
    return { kg: Number(w.valueNumeric), source: 'signed record' as const };
  return null;
}

const procedureSelect = {
  id: true,
  type: true,
  teeth: true,
  surfaces: true,
  detail: true,
  laAgent: true,
  laAdrenalineRatio: true,
  laCartridges: true,
  laCartridgeVolumeMl: true,
  laTechnique: true,
  laTotalMg: true,
  rubberDam: true,
  operator: true,
  consentReference: true,
  notes: true,
  voidedAt: true,
  voidReason: true,
  version: true,
  createdAt: true,
} as const satisfies Prisma.DentalProcedureSelect;
type ProcRow = Prisma.DentalProcedureGetPayload<{ select: typeof procedureSelect }>;

const laOf = (
  r: Pick<ProcRow, 'laAgent' | 'laAdrenalineRatio' | 'laCartridges' | 'laCartridgeVolumeMl' | 'laTechnique'>,
): LaRecord | undefined =>
  r.laAgent
    ? {
        agentId: r.laAgent as LaRecord['agentId'],
        cartridges: r.laCartridges as number,
        cartridgeVolumeMl: Number(r.laCartridgeVolumeMl),
        technique: r.laTechnique as LaRecord['technique'],
        ...(r.laAdrenalineRatio && { adrenalineRatio: r.laAdrenalineRatio }),
      }
    : undefined;

/** The visit's LA check with an optional replacement / addition; null when no LA is recorded. */
async function visitLa(db: Db, e: Enc, change: { replace?: string; add?: LaRecord }) {
  const rows = await db.dentalProcedure.findMany({
    where: {
      encounterId: e.id,
      voidedAt: null,
      laAgent: { not: null },
      ...(change.replace && { id: { not: change.replace } }),
    },
    select: procedureSelect,
  });
  const records = [...rows.map(laOf).filter((x): x is LaRecord => !!x), ...(change.add ? [change.add] : [])];
  if (!records.length) return { check: null, weight: await currentWeight(db, e) };
  const weight = await currentWeight(db, e);
  if (!weight)
    throw new AppError(
      422,
      'WEIGHT_REQUIRED',
      'Record the patient’s weight in this visit before local anaesthetic (dose limit)',
    );
  const check = laVisitCheck(records, weight.kg);
  if ('error' in check) throw badRequest(check.error);
  return { check, weight };
}

/** Sign gate for DENTISTRY encounters (called by the encounter signing route). */
export async function dentalSignCheck(db: Db, e: { id: string; patientId: string; draft: unknown }) {
  const chart = await db.dentalOdontogramVersion.findUnique({
    where: { encounterId: e.id },
    select: { content: true },
  });
  if (chart) {
    const problems = odontogramProblems(chart.content as unknown as OdontogramContent);
    if (problems.length) throw new AppError(422, 'ODONTOGRAM_INVALID', problems[0] as string, { problems });
  }
  const la = await db.dentalProcedure.findMany({
    where: { encounterId: e.id, voidedAt: null, laAgent: { not: null } },
    select: procedureSelect,
  });
  if (!la.length) return;
  const weight = await currentWeight(db, e);
  if (!weight) throw new AppError(422, 'WEIGHT_REQUIRED', 'Record the patient’s weight (local anaesthetic was given)');
  const check = laVisitCheck(
    la.map(laOf).filter((x): x is LaRecord => !!x),
    weight.kg,
  );
  if ('error' in check) throw badRequest(check.error);
  if (check.status === 'hard_stop') throw new AppError(422, 'LA_MAX_DOSE_EXCEEDED', check.message, { la: check });
}

/** Rule fact for the encounter's obligations: local anaesthetic recorded in this visit. */
export const laRecorded = async (db: Db, encounterId: string) =>
  (await db.dentalProcedure.count({ where: { encounterId, voidedAt: null, laAgent: { not: null } } })) > 0;

// ── odontogram ───────────────────────────────────────────────────────────────

const Item = z.strictObject({
  surface: z.enum(SURFACES).optional(),
  code: z.string().max(30),
  state: z.enum(['EXISTING', 'PLANNED', 'COMPLETED']),
  icdas: z.number().int().optional(),
  depth: z.string().max(20).optional(),
  material: z.string().max(20).optional(),
  condition: z.string().max(30).optional(),
  reason: z.string().max(20).optional(),
  quality: z.string().max(20).optional(),
  wear: z.string().max(20).optional(),
  note: z.string().trim().min(1).max(300).optional(),
});
const Odontogram = z.strictObject({
  dentition: z.enum(['PERMANENT', 'PRIMARY', 'MIXED']),
  teeth: z
    .array(
      z.strictObject({
        tooth: z.number().int(),
        mobility: z.number().int().optional(),
        notes: z.string().trim().min(1).max(500).optional(),
        items: z.array(Item).max(20),
      }),
    )
    .max(52),
});
const Change = z.object({
  tooth: z.number().int(),
  surface: z.string().nullable(),
  code: z.string(),
  kind: z.enum(['added', 'removed', 'changed']),
  before: z.string().nullable(),
  after: z.string().nullable(),
});
const VersionOut = z.object({
  id: z.string(),
  versionNo: z.number().int(),
  encounterId: z.string(),
  at: Iso,
  signed: z.boolean(),
  content: Odontogram,
  version: z.number().int(),
});
const OdontogramOut = z.object({
  editable: z.boolean(),
  draft: VersionOut.nullable(),
  previous: VersionOut.nullable(),
  /** What this visit's chart would start from (the previous one carried forward). */
  suggested: Odontogram.nullable(),
  diff: z.array(Change),
  problems: z.array(z.string()),
});
const versionSelect = {
  id: true,
  versionNo: true,
  encounterId: true,
  content: true,
  version: true,
  encounter: { select: { createdAt: true, status: true } },
} as const satisfies Prisma.DentalOdontogramVersionSelect;
const versionView = (v: Prisma.DentalOdontogramVersionGetPayload<{ select: typeof versionSelect }>) => ({
  id: v.id,
  versionNo: v.versionNo,
  encounterId: v.encounterId,
  at: v.encounter.createdAt,
  signed: v.encounter.status === 'SIGNED',
  content: v.content as unknown as z.infer<typeof Odontogram>,
  version: v.version,
});

/** The patient's latest signed version at this hospital (not this encounter's). */
const previousVersion = (db: Db, e: { id: string; hospitalId: string; patientId: string }) =>
  db.dentalOdontogramVersion.findFirst({
    where: {
      hospitalId: e.hospitalId,
      patientId: e.patientId,
      encounterId: { not: e.id },
      encounter: { status: 'SIGNED' },
    },
    orderBy: { versionNo: 'desc' },
    select: versionSelect,
  });

async function odontogramView(db: Db, e: Enc) {
  const [draft, previous] = await Promise.all([
    db.dentalOdontogramVersion.findUnique({ where: { encounterId: e.id }, select: versionSelect }),
    previousVersion(db, e),
  ]);
  const prevContent = previous ? (previous.content as unknown as OdontogramContent) : null;
  return {
    editable: e.status !== 'SIGNED',
    draft: draft ? versionView(draft) : null,
    previous: previous ? versionView(previous) : null,
    suggested: draft ? null : prevContent ? carryForward(prevContent) : null,
    diff: draft ? diffOdontograms(prevContent, draft.content as unknown as OdontogramContent) : [],
    problems: draft ? odontogramProblems(draft.content as unknown as OdontogramContent) : [],
  };
}

const EncounterParams = z.strictObject({ encounterId: z.uuid() });

route(dentalRouter, {
  method: 'GET',
  path: '/encounters/:encounterId/odontogram',
  summary: "This visit's odontogram, the previous version, the carried-forward start and the changes",
  action: 'dental.write',
  resource: ['encounter', 'params.encounterId'],
  params: EncounterParams,
  response: OdontogramOut,
  handler: async ({ db, actor, params }) =>
    odontogramView(db, await encounterFor(db, params.encounterId, actor, false)),
});

route(dentalRouter, {
  method: 'PUT',
  path: '/encounters/:encounterId/odontogram',
  summary: "Save this visit's odontogram (a new version after the previous one; optimistic version when editing)",
  action: 'dental.write',
  resource: ['encounter', 'params.encounterId'],
  params: EncounterParams,
  body: z.strictObject({ version: z.number().int().min(1).optional(), content: Odontogram }),
  status: 200,
  response: OdontogramOut,
  handler: async ({ db, actor, params, body }) => {
    const e = await encounterFor(db, params.encounterId, actor);
    const content = body.content as unknown as OdontogramContent;
    const problems = odontogramProblems(content);
    if (problems.length) throw new AppError(422, 'ODONTOGRAM_INVALID', problems[0] as string, { problems });
    const mine = await db.dentalOdontogramVersion.findUnique({
      where: { encounterId: e.id },
      select: { id: true, version: true },
    });
    if (mine) {
      if (body.version !== mine.version) throw conflict('VERSION_CONFLICT', STALE, { currentVersion: mine.version });
      const { count } = await db.dentalOdontogramVersion.updateMany({
        where: { id: mine.id, version: mine.version },
        data: {
          content: content as unknown as Prisma.InputJsonValue,
          dentition: content.dentition,
          version: { increment: 1 },
        },
      });
      if (!count) throw conflict('VERSION_CONFLICT', STALE);
    } else {
      // Version numbers are allocated one at a time per patient and hospital.
      await db.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`dental-odontogram:${e.hospitalId}:${e.patientId}`}))::text`;
      const [last, previous] = await Promise.all([
        db.dentalOdontogramVersion.aggregate({
          where: { hospitalId: e.hospitalId, patientId: e.patientId },
          _max: { versionNo: true },
        }),
        previousVersion(db, e),
      ]);
      await db.dentalOdontogramVersion.create({
        data: {
          hospitalId: e.hospitalId,
          patientId: e.patientId,
          encounterId: e.id,
          versionNo: (last._max.versionNo ?? 0) + 1,
          previousVersionId: previous?.id ?? null,
          dentition: content.dentition,
          content: content as unknown as Prisma.InputJsonValue,
          createdBy: actor?.userId as string,
        },
      });
    }
    return odontogramView(db, e);
  },
});

route(dentalRouter, {
  method: 'GET',
  path: '/patients/:patientId/odontogram',
  summary:
    'Odontogram versions of a patient (newest first; patients and other clinicians see signed ones) and the changes between two of them',
  action: 'dental.read',
  resource: ['patient', 'params.patientId'],
  params: z.strictObject({ patientId: Id }),
  query: z.strictObject({
    from: z.coerce.number().int().min(1).optional(),
    to: z.coerce.number().int().min(1).optional(),
  }),
  response: z.object({
    versions: z.array(VersionOut.omit({ content: true, version: true })),
    compare: z.object({ from: z.number().int().nullable(), to: z.number().int(), changes: z.array(Change) }).nullable(),
  }),
  handler: async ({ db, actor, resource, query }) => {
    const patientId = resource?.patientId as string;
    const rows = await db.dentalOdontogramVersion.findMany({
      where: {
        patientId,
        ...(actor?.role !== 'patient' && actor?.activeHospitalId && { hospitalId: actor.activeHospitalId }),
        // Drafts are their author's: others see signed versions only.
        OR: [
          { encounter: { status: 'SIGNED' } },
          ...(actor?.doctorId ? [{ encounter: { clinicianId: actor.doctorId } }] : []),
        ],
      },
      orderBy: { versionNo: 'desc' },
      take: 100,
      select: versionSelect,
    });
    const views = rows.map(versionView);
    const to = query.to !== undefined ? views.find((v) => v.versionNo === query.to) : views[0];
    if (query.to !== undefined && !to) throw notFound('Odontogram version');
    const from =
      query.from !== undefined
        ? views.find((v) => v.versionNo === query.from)
        : to
          ? views.find((v) => v.versionNo < to.versionNo)
          : undefined;
    if (query.from !== undefined && !from) throw notFound('Odontogram version');
    return {
      versions: views.map((v) => ({
        id: v.id,
        versionNo: v.versionNo,
        encounterId: v.encounterId,
        at: v.at,
        signed: v.signed,
      })),
      compare: to
        ? {
            from: from?.versionNo ?? null,
            to: to.versionNo,
            changes: diffOdontograms(
              (from?.content ?? null) as OdontogramContent | null,
              to.content as unknown as OdontogramContent,
            ),
          }
        : null,
    };
  },
});

// ── periodontal chart ────────────────────────────────────────────────────────

const PerioSiteZ = z.strictObject({
  pd: z.number().int().optional(),
  rec: z.number().int().optional(),
  bop: z.boolean().optional(),
  supp: z.boolean().optional(),
  plaque: z.boolean().optional(),
});
const PerioChartZ = z.strictObject({
  teeth: z
    .array(
      z.strictObject({
        tooth: z.number().int(),
        missing: z.boolean().optional(),
        sites: z.record(z.string().max(2), PerioSiteZ),
        mobility: z.number().int().optional(),
        furcation: z.record(z.string().max(2), z.number().int()).optional(),
        keratinisedMm: z.number().optional(),
        phenotype: z.string().max(10).optional(),
      }),
    )
    .max(52),
});
const Suggestion = z.object({ value: z.string().nullable(), reason: z.string(), calc: z.string() });
const PerioOut = z.object({
  editable: z.boolean(),
  chart: PerioChartZ.nullable(),
  version: z.number().int().nullable(),
  summary: z.record(z.string(), z.unknown()).nullable(),
  /** The previous signed chart's summary, for comparison. */
  previous: z.object({ at: Iso, summary: z.record(z.string(), z.unknown()) }).nullable(),
  suggestion: z.object({ stage: Suggestion, grade: Suggestion }),
  problems: z.array(z.string()),
});

/** Stage / grade suggestions (P2) from the chart and the visit's history; the clinician decides. */
async function suggestions(db: Db, e: Enc, summary: ReturnType<typeof perioSummary> | null) {
  const v = valuesOf(e);
  const bone = typeof v['dental.boneLossPercent'] === 'number' ? (v['dental.boneLossPercent'] as number) : null;
  const lost = typeof v['dental.teethLostPerio'] === 'number' ? (v['dental.teethLostPerio'] as number) : null;
  const stageCalc = `calc:${PERIO_STAGE_SUGGESTION.id}@${PERIO_STAGE_SUGGESTION.version}`;
  const gradeCalc = `calc:${PERIO_GRADE_SUGGESTION.id}@${PERIO_GRADE_SUGGESTION.version}`;
  let stage: z.infer<typeof Suggestion> = {
    value: null,
    reason: 'Needs the chart, radiographic bone loss and teeth lost to periodontitis',
    calc: stageCalc,
  };
  if (summary?.worstInterdentalCalMm != null && bone !== null && lost !== null) {
    const r = perioStageSuggestion({
      worstInterdentalCalMm: summary.worstInterdentalCalMm,
      boneLossPercent: bone,
      teethLostToPeriodontitis: lost,
    });
    stage = r.ok
      ? {
          value: r.value,
          reason: `Worst interdental CAL ${summary.worstInterdentalCalMm} mm, bone loss ${bone} %, ${lost} teeth lost (complexity factors are yours to add)`,
          calc: stageCalc,
        }
      : { value: null, reason: r.reason, calc: stageCalc };
  }
  let grade: z.infer<typeof Suggestion> = {
    value: null,
    reason: 'Needs radiographic bone loss and the patient’s age',
    calc: gradeCalc,
  };
  const p = await db.patient.findUniqueOrThrow({ where: { id: e.patientId }, select: { dob: true } });
  const years = p.dob ? age(p.dob.toISOString().slice(0, 10), new Date().toISOString().slice(0, 10)) : null;
  if (bone !== null && years?.ok) {
    const habits = (Array.isArray(v['dental.habits']) ? v['dental.habits'] : []) as Array<Record<string, unknown>>;
    const cigarettes = habits
      .filter((h) => h.product === 'CIGARETTES' && h.status === 'CURRENT')
      .reduce((s, h) => s + (typeof h.perDay === 'number' ? h.perDay : 0), 0);
    const hba1c =
      v['dental.diabetes'] === 'YES' && typeof v['dental.hba1c'] === 'number' ? (v['dental.hba1c'] as number) : null;
    const r = perioGradeSuggestion({
      boneLossPercent: bone,
      ageYears: years.value.years,
      cigarettesPerDay: cigarettes,
      diabeticHbA1cPercent: hba1c,
    });
    grade = r.ok
      ? {
          value: r.value,
          reason: `Bone loss ${bone} % at ${years.value.years} years; ${cigarettes} cigarettes a day${hba1c !== null ? `; HbA1c ${hba1c} %` : ''} (bidi and smokeless tobacco are not graded by this rule)`,
          calc: gradeCalc,
        }
      : { value: null, reason: r.reason, calc: gradeCalc };
  }
  return { stage, grade };
}

async function perioView(db: Db, e: Enc) {
  const [mine, prev] = await Promise.all([
    db.dentalPerioChart.findUnique({
      where: { encounterId: e.id },
      select: { content: true, summary: true, version: true },
    }),
    db.dentalPerioChart.findFirst({
      where: {
        patientId: e.patientId,
        hospitalId: e.hospitalId,
        encounterId: { not: e.id },
        encounter: { status: 'SIGNED' },
      },
      orderBy: { encounter: { createdAt: 'desc' } },
      select: { summary: true, encounter: { select: { createdAt: true } } },
    }),
  ]);
  const chart = (mine?.content ?? null) as unknown as PerioChart | null;
  const summary = chart ? perioSummary(chart) : null;
  return {
    editable: e.status !== 'SIGNED',
    chart: chart as z.infer<typeof PerioChartZ> | null,
    version: mine?.version ?? null,
    summary: summary as unknown as Record<string, unknown> | null,
    previous: prev ? { at: prev.encounter.createdAt, summary: prev.summary as Record<string, unknown> } : null,
    suggestion: await suggestions(db, e, summary),
    problems: chart ? perioProblems(chart) : [],
  };
}

route(dentalRouter, {
  method: 'GET',
  path: '/encounters/:encounterId/perio',
  summary:
    "This visit's periodontal chart, its summary, the previous chart's summary and the stage / grade suggestions",
  action: 'dental.write',
  resource: ['encounter', 'params.encounterId'],
  params: EncounterParams,
  response: PerioOut,
  handler: async ({ db, actor, params }) => perioView(db, await encounterFor(db, params.encounterId, actor, false)),
});

route(dentalRouter, {
  method: 'PUT',
  path: '/encounters/:encounterId/perio',
  summary: "Save this visit's periodontal chart (six sites per tooth; optimistic version when editing)",
  action: 'dental.write',
  resource: ['encounter', 'params.encounterId'],
  params: EncounterParams,
  body: z.strictObject({ version: z.number().int().min(1).optional(), chart: PerioChartZ }),
  status: 200,
  response: PerioOut,
  handler: async ({ db, actor, params, body }) => {
    const e = await encounterFor(db, params.encounterId, actor);
    const chart = body.chart as unknown as PerioChart;
    const problems = perioProblems(chart);
    if (problems.length) throw new AppError(422, 'PERIO_INVALID', problems[0] as string, { problems });
    const summary = perioSummary(chart) as unknown as Prisma.InputJsonValue;
    const mine = await db.dentalPerioChart.findUnique({
      where: { encounterId: e.id },
      select: { id: true, version: true },
    });
    if (mine) {
      if (body.version !== mine.version) throw conflict('VERSION_CONFLICT', STALE, { currentVersion: mine.version });
      const { count } = await db.dentalPerioChart.updateMany({
        where: { id: mine.id, version: mine.version },
        data: { content: chart as unknown as Prisma.InputJsonValue, summary, version: { increment: 1 } },
      });
      if (!count) throw conflict('VERSION_CONFLICT', STALE);
    } else
      await db.dentalPerioChart.create({
        data: {
          hospitalId: e.hospitalId,
          patientId: e.patientId,
          encounterId: e.id,
          content: chart as unknown as Prisma.InputJsonValue,
          summary,
          createdBy: actor?.userId as string,
        },
      });
    return perioView(db, e);
  },
});

// ── procedures ───────────────────────────────────────────────────────────────

const AGENT_IDS = LA_LIMITS.agents.map((a) => a.id) as [string, ...string[]];
const ProcedureBody = z.strictObject({
  type: z.enum(PROCEDURE_TYPES),
  teeth: z.array(z.number().int()).max(32),
  surfaces: z.array(z.enum(SURFACES)).max(7).optional(),
  la: z
    .strictObject({
      agentId: z.enum(AGENT_IDS),
      adrenalineRatio: z.string().trim().max(20).optional(),
      cartridges: z.number().int(),
      cartridgeVolumeMl: z.number(),
      technique: z.enum(LA_TECHNIQUES),
    })
    .optional(),
  rubberDam: z.boolean().optional(),
  operator: z.string().trim().max(120).optional(),
  consentReference: z.string().trim().max(120),
  detail: z.record(z.string().max(40), z.unknown()),
  notes: z.string().trim().min(1).max(1000).optional(),
});
type ProcedureInput = z.infer<typeof ProcedureBody>;

const LaOut = z.object({
  status: z.enum(['ok', 'warning', 'hard_stop']),
  agents: z.array(
    z.object({
      agentId: z.string(),
      label: z.string(),
      totalMg: z.number(),
      maxMg: z.number(),
      percentOfMax: z.number(),
    }),
  ),
  combinedPercent: z.number(),
  pendingClinicalReview: z.boolean(),
  message: z.string(),
});
const ProcedureOut = ProcedureBody.extend({
  id: z.string(),
  operator: z.string(),
  text: z.string(),
  laTotalMg: z.number().nullable(),
  voidedAt: IsoOpt,
  voidReason: z.string().nullable(),
  version: z.number().int(),
  createdAt: Iso,
});
const ProceduresOut = z.object({
  editable: z.boolean(),
  procedures: z.array(ProcedureOut),
  la: LaOut.nullable(),
  weight: z.object({ kg: z.number(), source: z.string() }).nullable(),
});

const procedureView = (r: ProcRow): z.input<typeof ProcedureOut> => {
  const la = laOf(r);
  return {
    id: r.id,
    type: r.type as ProcedureInput['type'],
    teeth: r.teeth,
    ...(r.surfaces.length && { surfaces: r.surfaces as ProcedureInput['surfaces'] }),
    ...(la && { la: la as ProcedureInput['la'] }),
    ...(r.rubberDam !== null && { rubberDam: r.rubberDam }),
    operator: r.operator,
    consentReference: r.consentReference,
    detail: r.detail as Record<string, unknown>,
    ...(r.notes && { notes: r.notes }),
    text: procedureText({
      type: r.type as ProcedureRecord['type'],
      teeth: r.teeth,
      surfaces: r.surfaces as ProcedureRecord['surfaces'],
    }),
    laTotalMg: r.laTotalMg === null ? null : Number(r.laTotalMg),
    voidedAt: r.voidedAt,
    voidReason: r.voidReason,
    version: r.version,
    createdAt: r.createdAt,
  };
};

async function proceduresView(db: Db, e: Enc) {
  const rows = await db.dentalProcedure.findMany({
    where: { encounterId: e.id },
    orderBy: { createdAt: 'asc' },
    select: procedureSelect,
  });
  const active = rows.filter((r) => !r.voidedAt);
  const records = active.map(laOf).filter((x): x is LaRecord => !!x);
  const weight = await currentWeight(db, e);
  const check = records.length && weight ? laVisitCheck(records, weight.kg) : null;
  return {
    editable: e.status !== 'SIGNED',
    procedures: rows.map(procedureView),
    la: check && !('error' in check) ? check : null,
    weight,
  };
}

/** Validates a procedure and the visit's LA with it; returns the row data. */
async function checkedProcedure(db: Db, e: Enc, body: ProcedureInput, replace?: string) {
  const record: ProcedureRecord = {
    type: body.type,
    teeth: body.teeth,
    ...(body.surfaces && { surfaces: body.surfaces }),
    ...(body.la && { la: body.la as LaRecord }),
    ...(body.rubberDam !== undefined && { rubberDam: body.rubberDam }),
    operator: body.operator || (e.clinician.fullName as string),
    consentReference: body.consentReference,
    detail: body.detail,
    ...(body.notes && { notes: body.notes }),
  };
  const problems = procedureProblems(record);
  if (problems.length) throw new AppError(422, 'PROCEDURE_INVALID', problems[0] as string, { problems });
  if (record.la) {
    const { check } = await visitLa(db, e, { ...(replace && { replace }), add: record.la });
    if (check?.status === 'hard_stop')
      throw new AppError(422, 'LA_MAX_DOSE_EXCEEDED', `${check.message} — not saved; this limit cannot be overridden`, {
        la: check,
      });
  }
  const agent = record.la ? LA_LIMITS.agents.find((a) => a.id === record.la?.agentId) : undefined;
  return {
    type: record.type,
    teeth: record.teeth,
    surfaces: record.surfaces ?? [],
    detail: record.detail as Prisma.InputJsonValue,
    laAgent: record.la?.agentId ?? null,
    laAdrenalineRatio: record.la?.adrenalineRatio ?? null,
    laCartridges: record.la?.cartridges ?? null,
    laCartridgeVolumeMl: record.la?.cartridgeVolumeMl ?? null,
    laTechnique: record.la?.technique ?? null,
    laTotalMg:
      record.la && agent
        ? Math.round(record.la.cartridges * record.la.cartridgeVolumeMl * agent.concentrationPercent * 10 * 10) / 10
        : null,
    rubberDam: record.rubberDam ?? null,
    operator: record.operator,
    consentReference: record.consentReference,
    notes: record.notes ?? null,
  };
}

route(dentalRouter, {
  method: 'GET',
  path: '/encounters/:encounterId/procedures',
  summary: "This visit's procedures and the local anaesthetic given so far against the patient's limit",
  action: 'dental.write',
  resource: ['encounter', 'params.encounterId'],
  params: EncounterParams,
  response: ProceduresOut,
  handler: async ({ db, actor, params }) =>
    proceduresView(db, await encounterFor(db, params.encounterId, actor, false)),
});

route(dentalRouter, {
  method: 'POST',
  path: '/encounters/:encounterId/procedures',
  summary:
    'Record a procedure (consent reference required; local anaesthetic above the visit maximum for the patient’s weight is refused — no override)',
  action: 'dental.write',
  resource: ['encounter', 'params.encounterId'],
  idempotent: true,
  params: EncounterParams,
  body: ProcedureBody,
  response: ProceduresOut,
  handler: async ({ db, actor, params, body }) => {
    const e = await encounterFor(db, params.encounterId, actor);
    const data = await checkedProcedure(db, e, body);
    await db.dentalProcedure.create({
      data: {
        ...data,
        hospitalId: e.hospitalId,
        patientId: e.patientId,
        encounterId: e.id,
        createdBy: actor?.userId as string,
      },
    });
    return proceduresView(db, e);
  },
});

const ProcParams = z.strictObject({ encounterId: z.uuid(), procedureId: z.uuid() });
async function ownProcedure(db: Db, e: Enc, id: string) {
  const p = await db.dentalProcedure.findUnique({
    where: { id },
    select: { id: true, encounterId: true, version: true, voidedAt: true },
  });
  if (!p || p.encounterId !== e.id) throw notFound('Procedure');
  if (p.voidedAt) throw conflict('PROCEDURE_VOIDED', 'This procedure was voided');
  return p;
}

route(dentalRouter, {
  method: 'PUT',
  path: '/encounters/:encounterId/procedures/:procedureId',
  summary: 'Correct a procedure of this visit (same checks; optimistic version)',
  action: 'dental.write',
  resource: ['encounter', 'params.encounterId'],
  params: ProcParams,
  body: ProcedureBody.extend({ version: z.number().int().min(1) }),
  status: 200,
  response: ProceduresOut,
  handler: async ({ db, actor, params, body: { version, ...body } }) => {
    const e = await encounterFor(db, params.encounterId, actor);
    const p = await ownProcedure(db, e, params.procedureId);
    if (p.version !== version) throw conflict('VERSION_CONFLICT', STALE, { currentVersion: p.version });
    const data = await checkedProcedure(db, e, body, p.id);
    const { count } = await db.dentalProcedure.updateMany({
      where: { id: p.id, version, voidedAt: null },
      data: { ...data, version: { increment: 1 } },
    });
    if (!count) throw conflict('VERSION_CONFLICT', STALE);
    return proceduresView(db, e);
  },
});

route(dentalRouter, {
  method: 'POST',
  path: '/encounters/:encounterId/procedures/:procedureId/void',
  summary: 'Void a procedure recorded in error (kept with the reason; never deleted)',
  action: 'dental.write',
  resource: ['encounter', 'params.encounterId'],
  idempotent: true,
  params: ProcParams,
  body: z.strictObject({ version: z.number().int().min(1), reason: z.string().trim().min(5).max(300) }),
  status: 200,
  response: ProceduresOut,
  handler: async ({ db, actor, params, body }) => {
    const e = await encounterFor(db, params.encounterId, actor);
    const p = await ownProcedure(db, e, params.procedureId);
    const { count } = await db.dentalProcedure.updateMany({
      where: { id: p.id, version: body.version, voidedAt: null },
      data: {
        voidedAt: new Date(),
        voidedBy: actor?.userId as string,
        voidReason: body.reason,
        version: { increment: 1 },
      },
    });
    if (!count) throw conflict('VERSION_CONFLICT', STALE);
    return proceduresView(db, e);
  },
});

// ── summary (clinician) and plan (patient) ───────────────────────────────────

const PlanItem = z.object({
  tooth: z.number().int(),
  text: z.string(),
  code: z.string(),
  surface: z.string().nullable(),
});
const latestSigned = (db: Db, patientId: string, hospitalId: string | null) =>
  db.dentalOdontogramVersion.findFirst({
    where: { patientId, ...(hospitalId && { hospitalId }), encounter: { status: 'SIGNED' } },
    orderBy: { encounter: { signedAt: 'desc' } },
    select: { versionNo: true, content: true, encounter: { select: { signedAt: true, createdAt: true } } },
  });
const planOf = (c: OdontogramContent | null) =>
  plannedItems(c).map(({ tooth, item }) => ({
    tooth,
    text: itemText(item),
    code: item.code,
    surface: item.surface ?? null,
  }));
const nextFollowUp = async (db: Db, patientId: string) => {
  const f = await db.followUp.findFirst({
    where: { patientId, workspace: 'DENTISTRY', status: { in: ['PLANNED', 'BOOKED'] } },
    orderBy: { dueDate: 'asc' },
    select: { dueDate: true, purpose: true },
  });
  return f ? { dueDate: f.dueDate.toISOString().slice(0, 10), purpose: f.purpose } : null;
};

route(dentalRouter, {
  method: 'GET',
  path: '/patients/:patientId/summary',
  summary: 'Dental progress: latest signed odontogram and its plan, periodontal trend, procedures done, next follow-up',
  action: 'dental.read',
  resource: ['patient', 'params.patientId'],
  params: z.strictObject({ patientId: Id }),
  response: z.object({
    odontogram: z.object({ versionNo: z.number().int(), at: Iso, content: Odontogram }).nullable(),
    plan: z.array(PlanItem),
    perio: z.array(
      z.object({
        at: Iso,
        bopPct: z.number().nullable(),
        plaquePct: z.number().nullable(),
        sitesPd4Plus: z.number().int(),
        worstInterdentalCalMm: z.number().nullable(),
      }),
    ),
    procedures: z.array(z.object({ at: Iso, text: z.string() })),
    nextFollowUp: z.object({ dueDate: z.string(), purpose: z.string() }).nullable(),
    visits: z.number().int(),
  }),
  handler: async ({ db, actor, resource }) => {
    const patientId = resource?.patientId as string;
    const hospitalId = actor?.role === 'patient' ? null : (actor?.activeHospitalId ?? null);
    const [chart, charts, procs, follow, visits] = await Promise.all([
      latestSigned(db, patientId, hospitalId),
      db.dentalPerioChart.findMany({
        where: { patientId, ...(hospitalId && { hospitalId }), encounter: { status: 'SIGNED' } },
        orderBy: { encounter: { createdAt: 'asc' } },
        take: 50,
        select: { summary: true, encounter: { select: { createdAt: true } } },
      }),
      db.dentalProcedure.findMany({
        where: { patientId, ...(hospitalId && { hospitalId }), voidedAt: null, encounter: { status: 'SIGNED' } },
        orderBy: { createdAt: 'desc' },
        take: 50,
        select: { type: true, teeth: true, surfaces: true, createdAt: true },
      }),
      nextFollowUp(db, patientId),
      db.encounter.count({
        where: { patientId, workspace: 'DENTISTRY', status: 'SIGNED', ...(hospitalId && { hospitalId }) },
      }),
    ]);
    const content = (chart?.content ?? null) as unknown as OdontogramContent | null;
    return {
      odontogram: chart
        ? {
            versionNo: chart.versionNo,
            at: chart.encounter.signedAt ?? chart.encounter.createdAt,
            content: content as z.infer<typeof Odontogram>,
          }
        : null,
      plan: planOf(content),
      perio: charts.map((c) => {
        const s = c.summary as Record<string, number | null>;
        return {
          at: c.encounter.createdAt,
          bopPct: s.bopPct ?? null,
          plaquePct: s.plaquePct ?? null,
          sitesPd4Plus: s.sitesPd4Plus ?? 0,
          worstInterdentalCalMm: s.worstInterdentalCalMm ?? null,
        };
      }),
      procedures: procs.map((p) => ({
        at: p.createdAt,
        text: procedureText({
          type: p.type as ProcedureRecord['type'],
          teeth: p.teeth,
          surfaces: p.surfaces as ProcedureRecord['surfaces'],
        }),
      })),
      nextFollowUp: follow,
      visits,
    };
  },
});

route(dentalRouter, {
  method: 'GET',
  path: '/me',
  summary:
    'My dental treatment plan (planned items by tooth), the chart summary, my latest dental prescription and instructions, and my next visit',
  action: 'self.read',
  resource: 'self',
  response: z.object({
    plan: z.array(PlanItem),
    chart: z
      .object({
        at: Iso,
        dentition: z.string(),
        teeth: z.array(
          z.object({
            tooth: z.number().int(),
            existing: z.number().int(),
            planned: z.number().int(),
            completed: z.number().int(),
          }),
        ),
      })
      .nullable(),
    prescription: z
      .object({
        id: z.string(),
        issuedAt: IsoOpt,
        medicines: z.array(
          z.object({
            medicine: z.string(),
            how: z.string(),
            duration: z.string().nullable(),
            instructions: z.string().nullable(),
          }),
        ),
        procedures: z.array(z.string()),
        postOp: z.string().nullable(),
        diet: z.string().nullable(),
        oralHygiene: z.string().nullable(),
        reviewDate: z.string().nullable(),
      })
      .nullable(),
    nextFollowUp: z.object({ dueDate: z.string(), purpose: z.string() }).nullable(),
  }),
  handler: async ({ db, actor }) => {
    const patientId = actor?.patientId as string;
    const [chart, rx, follow] = await Promise.all([
      latestSigned(db, patientId, null),
      db.prescription.findFirst({
        where: { patientId, status: 'ISSUED', template: 'DENTAL', deletedAt: null },
        orderBy: { issuedAt: 'desc' },
        select: {
          id: true,
          issuedAt: true,
          templateData: true,
          items: {
            orderBy: { position: 'asc' },
            select: {
              drugText: true,
              strength: true,
              form: true,
              dose: true,
              doseUnit: true,
              timesPerDay: true,
              intervalHours: true,
              prn: true,
              timing: true,
              durationDays: true,
              instructions: true,
            },
          },
        },
      }),
      nextFollowUp(db, patientId),
    ]);
    const content = (chart?.content ?? null) as unknown as OdontogramContent | null;
    const data = (rx?.templateData ?? {}) as Record<string, unknown>;
    const str = (k: string) => (typeof data[k] === 'string' ? (data[k] as string) : null);
    return {
      plan: planOf(content),
      chart: content
        ? {
            at: chart?.encounter.signedAt ?? (chart?.encounter.createdAt as Date),
            dentition: content.dentition,
            teeth: content.teeth
              .filter((t) => t.items.length)
              .map((t) => ({
                tooth: t.tooth,
                existing: t.items.filter((i) => i.state === 'EXISTING').length,
                planned: t.items.filter((i) => i.state === 'PLANNED').length,
                completed: t.items.filter((i) => i.state === 'COMPLETED').length,
              })),
          }
        : null,
      prescription: rx
        ? {
            id: rx.id,
            issuedAt: rx.issuedAt,
            medicines: rx.items.map((it) => ({
              medicine: [it.drugText, it.strength, it.form].filter(Boolean).join(' '),
              how: [
                it.dose !== null ? `${Number(it.dose)}${it.doseUnit ? ` ${it.doseUnit}` : ''}` : null,
                it.timesPerDay
                  ? `${it.timesPerDay} time${it.timesPerDay > 1 ? 's' : ''} a day`
                  : it.intervalHours
                    ? `every ${Number(it.intervalHours)} hours`
                    : it.prn
                      ? 'when needed'
                      : null,
                it.timing,
              ]
                .filter(Boolean)
                .join(', '),
              duration: it.durationDays ? `${it.durationDays} day${it.durationDays > 1 ? 's' : ''}` : null,
              instructions: it.instructions,
            })),
            procedures: Array.isArray(data.procedures) ? (data.procedures as string[]) : [],
            postOp: str('postOp'),
            diet: str('diet'),
            oralHygiene: str('oralHygiene'),
            reviewDate: str('reviewDate'),
          }
        : null,
      nextFollowUp: follow,
    };
  },
});
