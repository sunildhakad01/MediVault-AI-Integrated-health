// /api/v1/psych — the Clinical Psychology / Counselling workspace (brief §7.4, §7.0.13):
// - the instrument registry (licence-gated) and administrations scored on the server from
//   responses by item position (no item wording); licensed instruments only as external
//   results (numbers); the deterministic risk workflow (PHQ-9 item 9, EPDS item 10, disclosures);
// - the Clinical Treatment Plan and the safety plan, versioned inside the author's encounter;
//   a safety plan created or reviewed in a risk encounter is required before sign-off;
// - psychotherapy process notes: encrypted at application level, row-level security with no
//   bypass (author and an explicitly granted supervisor only), PSYCHOTHERAPY_NOTES consent;
//   never in the record, timeline, PDFs, exports, AI or the patient portal;
// - outcome tracking with reliable change, and the patient's own view (plan goals, homework
//   check-ins as P4, measures, safety plan with the crisis line, next session).
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Prisma, PrismaClient } from '@prisma/client';
import { age, rci } from '@medivault/clinical-core/calc';
import { checkDraft } from '@medivault/clinical-core/fields';
import { formById } from '@medivault/clinical-core/forms';
import { renderable, scoreInstrument, SCORERS, type LicenceStatus } from '@medivault/clinical-core/instruments';
import {
  CRISIS_LINES,
  HOMEWORK_COMPLETION,
  MODALITIES,
  REFERRAL_TARGETS,
  diffSafetyPlans,
  diffTreatmentPlans,
  riskTriggers,
  safetyPlanProblems,
  treatmentPlanProblems,
  type PlanChange,
  type SafetyPlanContent,
  type TreatmentPlanContent,
} from '@medivault/clinical-core/psych';
import { guardedRouter } from '../../platform/http/policy.ts';
import { DateOnly, Id, Iso, IsoOpt, route } from '../../platform/http/route.ts';
import { AppError, badRequest, conflict, notFound } from '../../platform/http/errors.ts';
import type { ActorContext } from '../../platform/authz/engine.ts';
import { canonicalJSON } from '../../platform/audit/chain.ts';
import { adminActorOf, recordAdmin } from '../../platform/audit/admin.ts';
import { open, seal } from '../../platform/crypto/secretbox.ts';
import { notifyUser } from '../../platform/outbox/outbox.ts';
import { queueRender } from '../documents/render.ts';

export const psychRouter = guardedRouter('backend/src/modules/psych/routes.ts');

type Db = PrismaClient | Prisma.TransactionClient;
const DAY = 86_400_000;
const today = () => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);
const STALE = 'This changed in another window. Reload to continue.';
const num = (v: Prisma.Decimal | null) => (v === null ? null : Number(v));

// ── the encounter ────────────────────────────────────────────────────────────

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
      createdAt: true,
      formDefinitionId: true,
      formDefinitionVersion: true,
    },
  });
  if (!e || e.clinicianId !== actor?.doctorId) throw notFound('Encounter');
  if (e.workspace !== 'PSYCHOLOGY') throw conflict('NOT_PSYCHOLOGY', 'This is done in a psychology encounter');
  if (open && e.status === 'SIGNED') throw conflict('ENCOUNTER_SIGNED', 'This encounter is signed');
  return e;
}
type Enc = Awaited<ReturnType<typeof encounterFor>>;

/** Risk triggers of an encounter: its working copy and its (non-voided) administrations. */
export async function encounterRisk(
  db: Db,
  e: { id: string; draft: unknown; formDefinitionId: string; formDefinitionVersion: number },
) {
  const form = formById(e.formDefinitionId, e.formDefinitionVersion);
  const values = form ? checkDraft(form, (e.draft ?? {}) as Record<string, unknown>).values : {};
  const given = await db.instrumentAdministration.findMany({
    where: { encounterId: e.id, voidedAt: null },
    select: { instrumentId: true, riskEscalation: true },
  });
  return { triggers: riskTriggers(values, given), administered: given.length };
}

/** Before signing a psychology encounter with a risk trigger: a safety plan made or reviewed here. */
export async function psychSignCheck(
  db: Db,
  e: { id: string; draft: unknown; formDefinitionId: string; formDefinitionVersion: number },
) {
  const { triggers } = await encounterRisk(db, e);
  if (!triggers.length) return;
  const [made, reviewed] = await Promise.all([
    db.psychSafetyPlanVersion.count({ where: { encounterId: e.id, status: { in: ['PUBLISHED', 'SUPERSEDED'] } } }),
    db.psychSafetyPlanReview.count({ where: { encounterId: e.id } }),
  ]);
  if (!made && !reviewed)
    throw new AppError(422, 'SAFETY_PLAN_REQUIRED', 'Create or review the safety plan in this session before signing', {
      triggers,
    });
}

// ── instrument registry ──────────────────────────────────────────────────────

const RegistryOut = z.object({
  id: z.string(),
  name: z.string(),
  workspace: z.string(),
  version: z.string(),
  licenceStatus: z.string(),
  enabled: z.boolean(),
  renderable: z.boolean(),
  citation: z.string(),
  attributionText: z.string().nullable(),
  hasItemText: z.boolean(),
  scoring: z
    .object({
      mode: z.enum(['ITEMS', 'SUBSCALES']),
      itemCount: z.number().int().nullable(),
      itemMin: z.number().int().nullable(),
      itemMax: z.number().int().nullable(),
      subscales: z.array(z.string()).nullable(),
      riskItem: z.number().int().nullable(),
    })
    .nullable(),
  rciConfigured: z.boolean(),
});
const registrySelect = {
  id: true,
  name: true,
  workspace: true,
  version: true,
  licenceStatus: true,
  enabled: true,
  source: true,
  attributionText: true,
  customerLicenceRef: true,
  itemText: true,
  sd: true,
} as const satisfies Prisma.InstrumentRegistryEntrySelect;
const registryView = (r: Prisma.InstrumentRegistryEntryGetPayload<{ select: typeof registrySelect }>) => {
  const s = SCORERS[r.id];
  return {
    id: r.id,
    name: r.name,
    workspace: r.workspace,
    version: r.version,
    licenceStatus: r.licenceStatus,
    enabled: r.enabled,
    renderable: renderable({
      enabled: r.enabled,
      licenceStatus: r.licenceStatus as LicenceStatus,
      customerLicenceRef: r.customerLicenceRef,
    }),
    citation: r.source,
    attributionText: r.attributionText,
    hasItemText: r.itemText !== null,
    scoring: s
      ? {
          mode: s.mode,
          itemCount: s.itemCount ?? null,
          itemMin: s.itemMin ?? null,
          itemMax: s.itemMax ?? null,
          subscales: s.subscales ? [...s.subscales] : null,
          riskItem: s.riskItem ?? null,
        }
      : null,
    rciConfigured: r.sd !== null,
  };
};

route(psychRouter, {
  method: 'GET',
  path: '/instruments',
  summary: 'The instrument registry: licence status, whether each can be administered here, scoring layout',
  action: 'psych.instruments',
  resource: 'none',
  query: z.strictObject({ workspace: z.string().max(20).optional() }),
  response: z.array(RegistryOut),
  handler: async ({ db, query }) => {
    const rows = await db.instrumentRegistryEntry.findMany({
      where: { ...(query.workspace && { workspace: query.workspace }) },
      orderBy: [{ workspace: 'asc' }, { name: 'asc' }],
      select: registrySelect,
    });
    return rows.map(registryView);
  },
});

route(psychRouter, {
  method: 'PUT',
  path: '/instruments/:id',
  summary:
    'Record an instrument’s licence, attribution or reliability data (platform administrators; enabling a non-free instrument needs a customer licence reference)',
  action: 'platform.registries',
  resource: 'none',
  params: z.strictObject({ id: z.string().min(1).max(40) }),
  body: z.strictObject({
    enabled: z.boolean().optional(),
    customerLicenceRef: z.string().trim().min(3).max(200).nullable().optional(),
    permittedUse: z.string().trim().min(3).max(1000).nullable().optional(),
    attributionText: z.string().trim().min(3).max(2000).nullable().optional(),
    reliabilityData: z
      .strictObject({
        sd: z.number().positive().max(1e6),
        reliability: z.number().min(0).max(0.99999),
        source: z.string().trim().min(5).max(300),
      })
      .nullable()
      .optional(),
  }),
  status: 200,
  response: RegistryOut,
  handler: async ({ db, actor, req, params, body }) => {
    const before = await db.instrumentRegistryEntry.findUnique({ where: { id: params.id } });
    if (!before) throw notFound('Instrument');
    const { reliabilityData, ...rest } = body;
    const next = {
      ...rest,
      ...(reliabilityData !== undefined && {
        sd: reliabilityData?.sd ?? null,
        reliability: reliabilityData?.reliability ?? null,
        normsSource: reliabilityData?.source ?? null,
      }),
    };
    const enabled = next.enabled ?? before.enabled;
    const ref = next.customerLicenceRef !== undefined ? next.customerLicenceRef : before.customerLicenceRef;
    if (enabled && before.licenceStatus !== 'FREE' && !ref)
      throw conflict('LICENCE_REQUIRED', `${before.name} needs a customer licence reference before it can be enabled`);
    const after = await db.instrumentRegistryEntry.update({
      where: { id: params.id },
      data: { ...next, reviewedBy: actor?.userId as string, reviewedAt: new Date() },
      select: registrySelect,
    });
    await recordAdmin(db, adminActorOf(req), {
      action: 'instrument.update',
      targetType: 'instrument',
      targetId: params.id,
      before: { enabled: before.enabled, customerLicenceRef: before.customerLicenceRef },
      after: { enabled: after.enabled, customerLicenceRef: after.customerLicenceRef, rci: after.sd !== null },
    });
    return registryView(after);
  },
});

// ── administrations ──────────────────────────────────────────────────────────

const AdministrationOut = z.object({
  id: z.string(),
  instrumentId: z.string(),
  instrumentName: z.string(),
  mode: z.enum(['ITEMS', 'SUBSCALES', 'EXTERNAL']),
  responses: z.unknown().nullable(),
  rawScore: z.number().nullable(),
  derivedScores: z.record(z.string(), z.number()),
  percentile: z.number().nullable(),
  ciLow: z.number().nullable(),
  ciHigh: z.number().nullable(),
  severityBand: z.string().nullable(),
  riskEscalation: z.boolean(),
  interpretation: z.string().nullable(),
  clinicianNotes: z.string().nullable(),
  testDate: z.string(),
  ageAtTest: z.string().nullable(),
  voided: z.boolean(),
  voidReason: z.string().nullable(),
  createdAt: Iso,
});
const adminSelect = {
  id: true,
  instrumentId: true,
  instrument: { select: { name: true } },
  mode: true,
  responses: true,
  rawScore: true,
  derivedScores: true,
  percentile: true,
  ciLow: true,
  ciHigh: true,
  severityBand: true,
  riskEscalation: true,
  interpretation: true,
  clinicianNotes: true,
  testDate: true,
  ageAtTest: true,
  voidedAt: true,
  voidReason: true,
  createdAt: true,
} as const satisfies Prisma.InstrumentAdministrationSelect;
const adminView = (a: Prisma.InstrumentAdministrationGetPayload<{ select: typeof adminSelect }>) => ({
  id: a.id,
  instrumentId: a.instrumentId,
  instrumentName: a.instrument.name,
  mode: a.mode as 'ITEMS' | 'SUBSCALES' | 'EXTERNAL',
  responses: a.responses,
  rawScore: num(a.rawScore),
  derivedScores: a.derivedScores as Record<string, number>,
  percentile: num(a.percentile),
  ciLow: num(a.ciLow),
  ciHigh: num(a.ciHigh),
  severityBand: a.severityBand,
  riskEscalation: a.riskEscalation,
  interpretation: a.interpretation,
  clinicianNotes: a.clinicianNotes,
  testDate: a.testDate.toISOString().slice(0, 10),
  ageAtTest: a.ageAtTest,
  voided: a.voidedAt !== null,
  voidReason: a.voidReason,
  createdAt: a.createdAt,
});

const EncounterParams = z.strictObject({ encounterId: z.uuid() });
const Item = z.number().int().min(0).max(10);
const AdministerBody = z.discriminatedUnion('mode', [
  z.strictObject({
    mode: z.literal('ITEMS'),
    instrumentId: z.string().max(40),
    items: z.array(Item).min(1).max(100),
    clinicianNotes: z.string().trim().min(1).max(2000).optional(),
    testDate: DateOnly.optional(),
  }),
  z.strictObject({
    mode: z.literal('SUBSCALES'),
    instrumentId: z.string().max(40),
    subscales: z.record(z.string().max(30), z.number().int().min(0).max(1000)),
    clinicianNotes: z.string().trim().min(1).max(2000).optional(),
    testDate: DateOnly.optional(),
  }),
  // A licensed (or any) instrument administered outside MediVault: numbers only, no item content.
  z.strictObject({
    mode: z.literal('EXTERNAL'),
    instrumentId: z.string().max(40),
    rawScore: z.number().min(-1e6).max(1e6).optional(),
    derivedScores: z.record(z.string().max(40), z.number().min(-1e6).max(1e6)).optional(),
    percentile: z.number().min(0).max(100).optional(),
    ciLow: z.number().min(-1e6).max(1e6).optional(),
    ciHigh: z.number().min(-1e6).max(1e6).optional(),
    interpretation: z.string().trim().min(3).max(1000),
    clinicianNotes: z.string().trim().min(1).max(2000).optional(),
    testDate: DateOnly.optional(),
  }),
]);

const AdministrationsOut = z.object({
  administrations: z.array(AdministrationOut),
  triggers: z.array(z.object({ source: z.string(), detail: z.string() })),
});
async function administrationsView(db: Db, e: Enc) {
  const [rows, risk] = await Promise.all([
    db.instrumentAdministration.findMany({
      where: { encounterId: e.id },
      orderBy: { createdAt: 'asc' },
      select: adminSelect,
    }),
    encounterRisk(db, e),
  ]);
  return { administrations: rows.map(adminView), triggers: risk.triggers };
}

route(psychRouter, {
  method: 'GET',
  path: '/encounters/:encounterId/administrations',
  summary: 'Instruments administered in my psychology encounter, and its risk triggers',
  action: 'psych.write',
  resource: ['encounter', 'params.encounterId'],
  params: EncounterParams,
  response: AdministrationsOut,
  handler: async ({ db, actor, params }) =>
    administrationsView(db, await encounterFor(db, params.encounterId, actor, false)),
});

route(psychRouter, {
  method: 'POST',
  path: '/encounters/:encounterId/administrations',
  summary:
    'Record an administration: responses by item position (or subscale sums) scored on the server; licensed instruments only as external results',
  action: 'psych.write',
  resource: ['encounter', 'params.encounterId'],
  idempotent: true,
  params: EncounterParams,
  body: AdministerBody,
  response: AdministrationsOut,
  handler: async ({ db, actor, params, body }) => {
    const e = await encounterFor(db, params.encounterId, actor);
    const reg = await db.instrumentRegistryEntry.findUnique({ where: { id: body.instrumentId } });
    if (!reg) throw notFound('Instrument');
    const testDate = body.testDate ?? today();
    if (testDate > today()) throw badRequest('The test date cannot be in the future');
    const p = await db.patient.findUniqueOrThrow({ where: { id: e.patientId }, select: { dob: true } });
    const a = p.dob ? age(p.dob.toISOString().slice(0, 10), testDate) : null;
    const ageAtTest = a?.ok ? `${a.value.years};${a.value.months}` : null;
    let data: Omit<
      Prisma.InstrumentAdministrationUncheckedCreateInput,
      'hospitalId' | 'patientId' | 'encounterId' | 'administeredBy'
    >;
    if (body.mode === 'EXTERNAL') {
      data = {
        instrumentId: reg.id,
        instrumentVersion: reg.version,
        mode: 'EXTERNAL',
        rawScore: body.rawScore ?? null,
        derivedScores: body.derivedScores ?? {},
        percentile: body.percentile ?? null,
        ciLow: body.ciLow ?? null,
        ciHigh: body.ciHigh ?? null,
        interpretation: body.interpretation,
        clinicianNotes: body.clinicianNotes ?? null,
        testDate: new Date(`${testDate}T00:00:00Z`),
        ageAtTest,
      };
    } else {
      const ok = renderable({
        enabled: reg.enabled,
        licenceStatus: reg.licenceStatus as LicenceStatus,
        customerLicenceRef: reg.customerLicenceRef,
      });
      if (!ok)
        throw new AppError(
          403,
          'INSTRUMENT_NOT_ENABLED',
          `${reg.name} is not enabled here (${reg.licenceStatus.toLowerCase().replace(/_/g, ' ')}) — record an external result instead`,
        );
      const scored = scoreInstrument(
        reg.id,
        body.mode === 'ITEMS' ? { mode: 'ITEMS', items: body.items } : { mode: 'SUBSCALES', subscales: body.subscales },
      );
      if (!scored.ok) throw new AppError(422, 'INVALID_RESPONSES', scored.reason);
      const v = scored.value;
      data = {
        instrumentId: reg.id,
        instrumentVersion: reg.version,
        mode: body.mode,
        responses: body.mode === 'ITEMS' ? body.items : body.subscales,
        rawScore: v.raw,
        derivedScores: v.derived,
        severityBand: v.band,
        riskEscalation: v.riskEscalation,
        interpretation: v.subscaleBands
          ? Object.entries(v.subscaleBands)
              .map(([k, b]) => `${k}: ${b.replace(/_/g, ' ')}`)
              .join('; ')
          : null,
        clinicianNotes: body.clinicianNotes ?? null,
        testDate: new Date(`${testDate}T00:00:00Z`),
        ageAtTest,
      };
    }
    await db.instrumentAdministration.create({
      data: {
        ...data,
        hospitalId: e.hospitalId,
        patientId: e.patientId,
        encounterId: e.id,
        administeredBy: (actor as ActorContext).userId,
      },
    });
    return administrationsView(db, e);
  },
});

route(psychRouter, {
  method: 'POST',
  path: '/encounters/:encounterId/administrations/:id/void',
  summary: 'Void an administration entered in error (before signing; kept with the reason)',
  action: 'psych.write',
  resource: ['encounter', 'params.encounterId'],
  params: z.strictObject({ encounterId: z.uuid(), id: z.uuid() }),
  body: z.strictObject({ reason: z.string().trim().min(5).max(300) }),
  status: 200,
  response: AdministrationsOut,
  handler: async ({ db, actor, params, body }) => {
    const e = await encounterFor(db, params.encounterId, actor);
    const { count } = await db.instrumentAdministration.updateMany({
      where: { id: params.id, encounterId: e.id, voidedAt: null },
      data: { voidedAt: new Date(), voidedBy: (actor as ActorContext).userId, voidReason: body.reason },
    });
    if (!count) throw notFound('Administration');
    return administrationsView(db, e);
  },
});

// ── Clinical Treatment Plan and safety plan (versioned) ──────────────────────

const TreatmentContent = z.strictObject({
  modality: z.enum(MODALITIES),
  problems: z.array(z.string().trim().min(1).max(300)).max(10),
  goals: z.array(z.string().trim().min(1).max(300)).max(10),
  sessionFrequency: z.string().trim().max(100),
  sessionCount: z.number().int().min(1).max(200).optional(),
  interventions: z.string().trim().max(2000),
  homeworkApproach: z.string().trim().min(1).max(1000).optional(),
  recommendations: z.string().trim().min(1).max(2000).optional(),
  referrals: z.array(z.strictObject({ to: z.enum(REFERRAL_TARGETS), reason: z.string().trim().max(300) })).max(10),
  riskPlan: z.string().trim().min(1).max(2000).optional(),
  reviewDate: DateOnly.optional(),
});
const Contact = z.strictObject({ name: z.string().trim().max(120), phone: z.string().trim().max(20).optional() });
const SafetyContent = z.strictObject({
  warningSigns: z.array(z.string().trim().max(300)).max(10),
  copingStrategies: z.array(z.string().trim().max(300)).max(10),
  distractions: z.array(z.string().trim().max(300)).max(10),
  supportContacts: z.array(Contact).max(10),
  professionals: z.array(Contact).max(10),
  meansSafety: z.array(z.string().trim().max(300)).max(10),
});

interface PlanVersionRow {
  id: string;
  planId: string;
  versionNo: number;
  status: 'DRAFT' | 'PUBLISHED' | 'SUPERSEDED';
  encounterId: string | null;
  reasonForChange: string | null;
  content: unknown;
  publishedAt: Date | null;
  version: number;
  author: { fullName: string };
}
interface PlanRow {
  id: string;
  currentVersionId: string | null;
  versions: PlanVersionRow[];
}
/** The Prisma delegates a plan kind uses (both kinds have the same shape). */
interface PlanStore {
  plan: {
    findUnique(a: object): Promise<PlanRow | null>;
    findFirst(
      a: object,
    ): Promise<{ id: string; hospitalId: string; currentVersion: Omit<PlanVersionRow, 'author'> | null } | null>;
    create(a: object): Promise<PlanRow>;
    update(a: object): Promise<unknown>;
  };
  version: {
    create(a: object): Promise<unknown>;
    update(a: object): Promise<unknown>;
    updateMany(a: object): Promise<{ count: number }>;
    findMany(a: object): Promise<PlanVersionRow[]>;
  };
}
const versionSelect = {
  id: true,
  planId: true,
  versionNo: true,
  status: true,
  encounterId: true,
  reasonForChange: true,
  content: true,
  publishedAt: true,
  version: true,
  author: { select: { fullName: true } },
} as const;

interface PlanKind<C> {
  key: 'treatment' | 'safety';
  label: string;
  schema: z.ZodType<C>;
  problems: (c: C) => string[];
  diff: (a: C | null, b: C) => PlanChange[];
  store: (db: Db) => PlanStore;
}
const KINDS = {
  treatment: {
    key: 'treatment',
    label: 'treatment plan',
    schema: TreatmentContent as unknown as z.ZodType<TreatmentPlanContent>,
    problems: treatmentPlanProblems,
    diff: diffTreatmentPlans,
    store: (db: Db) => ({ plan: db.psychTreatmentPlan, version: db.psychTreatmentPlanVersion }) as unknown as PlanStore,
  } satisfies PlanKind<TreatmentPlanContent>,
  safety: {
    key: 'safety',
    label: 'safety plan',
    schema: SafetyContent as unknown as z.ZodType<SafetyPlanContent>,
    problems: safetyPlanProblems,
    diff: diffSafetyPlans,
    store: (db: Db) => ({ plan: db.psychSafetyPlan, version: db.psychSafetyPlanVersion }) as unknown as PlanStore,
  } satisfies PlanKind<SafetyPlanContent>,
};

const VersionOut = z.object({
  id: z.string(),
  planId: z.string(),
  versionNo: z.number().int(),
  status: z.enum(['DRAFT', 'PUBLISHED', 'SUPERSEDED']),
  encounterId: z.string().nullable(),
  authorName: z.string(),
  reasonForChange: z.string().nullable(),
  content: z.unknown(),
  publishedAt: IsoOpt,
  version: z.number().int(),
});
const versionView = ({ author, ...v }: PlanVersionRow) => ({ ...v, authorName: author.fullName });
const EditorOut = z.object({
  planId: z.string().nullable(),
  draft: VersionOut.nullable(),
  current: VersionOut.nullable(),
  problems: z.array(z.string()),
  /** Safety plan only: reviewed (unchanged) in this encounter. */
  reviewedHere: z.boolean(),
});

const planState = (db: Db, k: PlanKind<unknown>, hospitalId: string, patientId: string) =>
  k.store(db).plan.findUnique({
    where: { hospitalId_patientId: { hospitalId, patientId } },
    select: { id: true, currentVersionId: true, versions: { orderBy: { versionNo: 'desc' }, select: versionSelect } },
  });

async function planEditor(db: Db, k: PlanKind<unknown>, e: Enc) {
  const plan = await planState(db, k, e.hospitalId, e.patientId);
  const draft = plan?.versions.find((v) => v.status === 'DRAFT') ?? null;
  const current = plan?.versions.find((v) => v.id === plan.currentVersionId) ?? null;
  const reviewedHere =
    k.key === 'safety' && current
      ? (await db.psychSafetyPlanReview.count({ where: { encounterId: e.id, planVersionId: current.id } })) > 0 ||
        current.encounterId === e.id
      : false;
  return {
    planId: plan?.id ?? null,
    draft: draft ? versionView(draft) : null,
    current: current ? versionView(current) : null,
    problems: draft ? k.problems(draft.content) : [],
    reviewedHere,
  };
}

function planRoutes<C>(k: PlanKind<C>, path: string) {
  const kind = k as unknown as PlanKind<unknown>;
  route(psychRouter, {
    method: 'GET',
    path: `/encounters/:encounterId/${path}`,
    summary: `The ${k.label} being written in my psychology encounter, and the current one`,
    action: 'psych.write',
    resource: ['encounter', 'params.encounterId'],
    params: EncounterParams,
    response: EditorOut,
    handler: async ({ db, actor, params }) =>
      planEditor(db, kind, await encounterFor(db, params.encounterId, actor, false)),
  });
  route(psychRouter, {
    method: 'PUT',
    path: `/encounters/:encounterId/${path}`,
    summary: `Save the ${k.label} draft`,
    action: 'psych.write',
    resource: ['encounter', 'params.encounterId'],
    params: EncounterParams,
    body: z.strictObject({ version: z.number().int().min(1).optional(), content: k.schema }),
    status: 200,
    response: EditorOut,
    handler: async ({ db, actor, params, body }) => {
      const e = await encounterFor(db, params.encounterId, actor);
      const a = actor as ActorContext;
      const store = k.store(db);
      const plan =
        (await planState(db, kind, e.hospitalId, e.patientId)) ??
        (await store.plan.create({
          data: { hospitalId: e.hospitalId, patientId: e.patientId, createdBy: a.userId },
          select: { id: true, currentVersionId: true, versions: { select: versionSelect } },
        }));
      const draft = plan.versions.find((v) => v.status === 'DRAFT');
      if (draft) {
        if (body.version !== draft.version)
          throw conflict('VERSION_CONFLICT', STALE, { currentVersion: draft.version });
        const { count } = await store.version.updateMany({
          where: { id: draft.id, version: draft.version, status: 'DRAFT' },
          data: { content: body.content as Prisma.InputJsonValue, encounterId: e.id, version: { increment: 1 } },
        });
        if (!count) throw conflict('VERSION_CONFLICT', STALE);
      } else {
        await store.version.create({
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
      return planEditor(db, kind, e);
    },
  });
  route(psychRouter, {
    method: 'POST',
    path: `/encounters/:encounterId/${path}/publish`,
    summary: `Publish the ${k.label} draft (a reason for every version after the first)`,
    action: 'psych.write',
    resource: ['encounter', 'params.encounterId'],
    idempotent: true,
    params: EncounterParams,
    body: z.strictObject({
      version: z.number().int().min(1),
      reasonForChange: z.string().trim().min(10, 'Say why it changed (at least 10 characters)').max(1000).optional(),
    }),
    status: 200,
    response: EditorOut,
    handler: async ({ db, actor, params, body }) => {
      const e = await encounterFor(db, params.encounterId, actor);
      const store = k.store(db);
      const plan = await planState(db, kind, e.hospitalId, e.patientId);
      const draft = plan?.versions.find((v) => v.status === 'DRAFT');
      if (!plan || !draft) throw conflict('NO_DRAFT', `There is no ${k.label} draft to publish`);
      if (draft.version !== body.version) throw conflict('VERSION_CONFLICT', STALE);
      const problems = k.problems(draft.content as C);
      if (problems.length) throw new AppError(422, 'PLAN_INVALID', problems[0] as string, { problems });
      if (draft.versionNo > 1 && !body.reasonForChange) throw badRequest('Say why it changed (at least 10 characters)');
      const reason = draft.versionNo > 1 ? (body.reasonForChange as string) : null;
      const contentHash = createHash('sha256')
        .update(
          canonicalJSON({
            planId: plan.id,
            kind: k.key,
            versionNo: draft.versionNo,
            previousVersionId: plan.currentVersionId,
            reason,
            content: draft.content,
          }),
        )
        .digest('hex');
      if (plan.currentVersionId)
        await store.version.update({ where: { id: plan.currentVersionId }, data: { status: 'SUPERSEDED' } });
      const { count } = await store.version.updateMany({
        where: { id: draft.id, version: draft.version, status: 'DRAFT' },
        data: {
          status: 'PUBLISHED',
          publishedAt: new Date(),
          contentHash,
          reasonForChange: reason,
          previousVersionId: plan.currentVersionId,
          encounterId: e.id,
          version: { increment: 1 },
        },
      });
      if (!count) throw conflict('VERSION_CONFLICT', STALE);
      await store.plan.update({
        where: { id: plan.id },
        data: { currentVersionId: draft.id, version: { increment: 1 } },
      });
      if (k.key === 'treatment')
        await queueRender(
          db,
          { kind: 'TREATMENT_PLAN', sourceId: plan.id, sourceVersion: draft.versionNo },
          e.hospitalId,
        );
      const patient = await db.patient.findUniqueOrThrow({ where: { id: e.patientId }, select: { userId: true } });
      if (patient.userId)
        await notifyUser(
          db,
          {
            userId: patient.userId,
            type: k.key === 'treatment' ? 'treatment_plan' : 'safety_plan',
            title: k.key === 'treatment' ? 'Your therapy plan' : 'Your safety plan',
            message: `Your ${k.label} (version ${draft.versionNo}) is ready to view.`,
            metadata: { planId: plan.id, versionNo: draft.versionNo },
          },
          e.hospitalId,
        );
      return planEditor(db, kind, e);
    },
  });
  route(psychRouter, {
    method: 'GET',
    path: `/${path}s/:planId/versions/:versionNo`,
    summary: `One published version of a ${k.label}, with its changes from the version before`,
    action: 'psych.read',
    resource: [k.key === 'treatment' ? 'psych_treatment_plan' : 'psych_safety_plan', 'params.planId'],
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
      const rows = await k.store(db).version.findMany({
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
      return { ...versionView(v), changes: k.diff(before ? (before.content as C) : null, v.content as C) };
    },
  });
}
planRoutes(KINDS.treatment, 'treatment-plan');
planRoutes(KINDS.safety, 'safety-plan');

route(psychRouter, {
  method: 'POST',
  path: '/encounters/:encounterId/safety-plan/review',
  summary: 'Record that the current safety plan was reviewed with the client in this session (unchanged)',
  action: 'psych.write',
  resource: ['encounter', 'params.encounterId'],
  params: EncounterParams,
  status: 200,
  response: EditorOut,
  handler: async ({ db, actor, params }) => {
    const e = await encounterFor(db, params.encounterId, actor);
    const plan = await planState(db, KINDS.safety as unknown as PlanKind<unknown>, e.hospitalId, e.patientId);
    if (!plan?.currentVersionId) throw conflict('NO_SAFETY_PLAN', 'There is no safety plan yet — create one');
    await db.psychSafetyPlanReview.upsert({
      where: { encounterId_planVersionId: { encounterId: e.id, planVersionId: plan.currentVersionId } },
      create: {
        hospitalId: e.hospitalId,
        patientId: e.patientId,
        encounterId: e.id,
        planVersionId: plan.currentVersionId,
        reviewedBy: (actor as ActorContext).userId,
      },
      update: {},
    });
    return planEditor(db, KINDS.safety as unknown as PlanKind<unknown>, e);
  },
});

// ── psychotherapy process notes (author and granted supervisor only) ─────────

const noteContext = (encounterId: string, authorUserId: string) => `psych.process-note:${encounterId}:${authorUserId}`;
const NoteOut = z.object({
  text: z.string(),
  version: z.number().int().nullable(),
  locked: z.boolean(),
  updatedAt: IsoOpt,
});

route(psychRouter, {
  method: 'GET',
  path: '/encounters/:encounterId/process-note',
  summary: 'My process notes for this session (only the author; never in the record, timeline, exports or portal)',
  action: 'psych.notes.read',
  resource: ['encounter', 'params.encounterId'],
  params: EncounterParams,
  response: NoteOut,
  handler: async ({ db, actor, params }) => {
    const e = await encounterFor(db, params.encounterId, actor, false);
    const userId = (actor as ActorContext).userId;
    const n = await db.psychProcessNote.findUnique({
      where: { encounterId_authorUserId: { encounterId: e.id, authorUserId: userId } },
      select: { ciphertext: true, keyId: true, version: true, lockedAt: true, updatedAt: true },
    });
    if (!n) return { text: '', version: null, locked: e.status === 'SIGNED', updatedAt: null };
    return {
      text: open(n.ciphertext, noteContext(e.id, userId), n.keyId).toString('utf8'),
      version: n.version,
      locked: n.lockedAt !== null,
      updatedAt: n.updatedAt,
    };
  },
});

route(psychRouter, {
  method: 'PUT',
  path: '/encounters/:encounterId/process-note',
  summary: 'Save my process notes for this session (encrypted; editable until the session is signed)',
  action: 'psych.notes.write',
  resource: ['encounter', 'params.encounterId'],
  params: EncounterParams,
  body: z.strictObject({ version: z.number().int().min(1).optional(), text: z.string().max(20_000) }),
  status: 200,
  response: NoteOut,
  handler: async ({ db, actor, params, body }) => {
    const e = await encounterFor(db, params.encounterId, actor);
    const userId = (actor as ActorContext).userId;
    const { ciphertext, keyId } = seal(body.text, noteContext(e.id, userId));
    const existing = await db.psychProcessNote.findUnique({
      where: { encounterId_authorUserId: { encounterId: e.id, authorUserId: userId } },
      select: { id: true, version: true },
    });
    let saved;
    if (existing) {
      if (body.version !== existing.version)
        throw conflict('VERSION_CONFLICT', STALE, { currentVersion: existing.version });
      const { count } = await db.psychProcessNote.updateMany({
        where: { id: existing.id, version: existing.version },
        data: { ciphertext: Buffer.from(ciphertext), keyId, version: { increment: 1 } },
      });
      if (!count) throw conflict('VERSION_CONFLICT', STALE);
      saved = await db.psychProcessNote.findUniqueOrThrow({
        where: { id: existing.id },
        select: { version: true, updatedAt: true },
      });
    } else {
      saved = await db.psychProcessNote.create({
        data: {
          hospitalId: e.hospitalId,
          patientId: e.patientId,
          encounterId: e.id,
          authorUserId: userId,
          ciphertext: Buffer.from(ciphertext),
          keyId,
        },
        select: { version: true, updatedAt: true },
      });
    }
    return { text: body.text, version: saved.version, locked: false, updatedAt: saved.updatedAt };
  },
});

route(psychRouter, {
  method: 'GET',
  path: '/patients/:patientId/process-notes',
  summary: 'Process notes I may read for a patient: my own, and those of clinicians who granted me supervision',
  action: 'psych.notes.read',
  resource: ['patient', 'params.patientId'],
  params: z.strictObject({ patientId: Id }),
  response: z.array(
    z.object({ encounterId: z.string(), authorUserId: z.string(), own: z.boolean(), text: z.string(), updatedAt: Iso }),
  ),
  handler: async ({ db, actor, resource }) => {
    // Row-level security returns only rows this user may see (author or granted supervisor).
    const rows = await db.psychProcessNote.findMany({
      where: { patientId: resource?.patientId as string },
      orderBy: { createdAt: 'asc' },
      select: { encounterId: true, authorUserId: true, ciphertext: true, keyId: true, updatedAt: true },
    });
    const me = (actor as ActorContext).userId;
    return rows.map((n) => ({
      encounterId: n.encounterId,
      authorUserId: n.authorUserId,
      own: n.authorUserId === me,
      text: open(n.ciphertext, noteContext(n.encounterId, n.authorUserId), n.keyId).toString('utf8'),
      updatedAt: n.updatedAt,
    }));
  },
});

route(psychRouter, {
  method: 'POST',
  path: '/supervisions',
  summary: 'Let a supervising clinician at this hospital read my process notes',
  action: 'psych.supervision',
  resource: 'tenant',
  body: z.strictObject({ supervisorUserId: z.string().min(1).max(64) }),
  response: z.object({ id: z.string() }),
  handler: async ({ db, actor, body }) => {
    const a = actor as ActorContext;
    if (body.supervisorUserId === a.userId) throw badRequest('You cannot supervise yourself');
    const clinician = await db.hospitalMembership.findFirst({
      where: {
        userId: body.supervisorUserId,
        hospitalId: a.activeHospitalId as string,
        role: 'doctor',
        status: 'ACTIVE',
      },
      select: { id: true },
    });
    if (!clinician) throw notFound('Clinician at this hospital');
    return db.psychNoteSupervision.create({
      data: {
        authorUserId: a.userId,
        supervisorUserId: body.supervisorUserId,
        hospitalId: a.activeHospitalId as string,
      },
      select: { id: true },
    });
  },
});

route(psychRouter, {
  method: 'POST',
  path: '/supervisions/:id/revoke',
  summary: 'Withdraw a supervisor’s access to my process notes',
  action: 'psych.supervision',
  resource: 'tenant',
  params: z.strictObject({ id: z.uuid() }),
  status: 200,
  response: z.object({ revoked: z.literal(true) }),
  handler: async ({ db, actor, params }) => {
    const { count } = await db.psychNoteSupervision.updateMany({
      where: { id: params.id, authorUserId: (actor as ActorContext).userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (!count) throw notFound('Supervision');
    return { revoked: true as const };
  },
});

// ── outcomes: the clinician's view and the patient's own ─────────────────────

const OutcomePoint = z.object({
  date: z.string(),
  raw: z.number().nullable(),
  derived: z.record(z.string(), z.number()),
  band: z.string().nullable(),
  external: z.boolean(),
});
const Outcome = z.object({
  instrumentId: z.string(),
  name: z.string(),
  points: z.array(OutcomePoint),
  /** Latest against the first, when the registry holds SD and reliability. */
  reliableChange: z
    .object({
      rci: z.number(),
      reliable: z.boolean(),
      direction: z.enum(['improved', 'worsened', 'no_reliable_change']),
    })
    .nullable(),
});

/** Higher is worse on every scored instrument here (symptom measures). */
async function outcomes(db: Db, patientId: string, hospitalId: string | null) {
  const rows = await db.instrumentAdministration.findMany({
    where: { patientId, voidedAt: null, ...(hospitalId && { hospitalId }), encounter: { status: 'SIGNED' } },
    orderBy: [{ testDate: 'asc' }, { createdAt: 'asc' }],
    select: {
      instrumentId: true,
      mode: true,
      rawScore: true,
      derivedScores: true,
      severityBand: true,
      testDate: true,
      instrument: { select: { name: true, sd: true, reliability: true } },
    },
    take: 1000,
  });
  const by = new Map<string, z.infer<typeof Outcome>>();
  for (const r of rows) {
    const o = by.get(r.instrumentId) ?? {
      instrumentId: r.instrumentId,
      name: r.instrument.name,
      points: [],
      reliableChange: null,
    };
    o.points.push({
      date: r.testDate.toISOString().slice(0, 10),
      raw: num(r.rawScore),
      derived: r.derivedScores as Record<string, number>,
      band: r.severityBand,
      external: r.mode === 'EXTERNAL',
    });
    const first = o.points[0];
    const last = o.points.at(-1);
    if (
      r.instrument.sd !== null &&
      r.instrument.reliability !== null &&
      first &&
      last &&
      o.points.length > 1 &&
      first.raw !== null &&
      last.raw !== null
    ) {
      const c = rci({
        before: first.raw,
        after: last.raw,
        sd: Number(r.instrument.sd),
        reliability: Number(r.instrument.reliability),
      });
      o.reliableChange = c.ok
        ? {
            rci: Math.round(c.value.rci * 100) / 100,
            reliable: c.value.reliable,
            direction: !c.value.reliable ? 'no_reliable_change' : c.value.rci < 0 ? 'improved' : 'worsened',
          }
        : null;
    }
    by.set(r.instrumentId, o);
  }
  return [...by.values()];
}

const PlanBrief = z
  .object({ planId: z.string(), versionNo: z.number().int(), publishedAt: IsoOpt, content: z.unknown() })
  .nullable();
async function currentPlan(db: Db, kind: 'treatment' | 'safety', patientId: string, hospitalId: string | null) {
  const p = await KINDS[kind].store(db).plan.findFirst({
    where: { patientId, ...(hospitalId && { hospitalId }), currentVersionId: { not: null } },
    orderBy: { updatedAt: 'desc' },
    select: {
      id: true,
      hospitalId: true,
      currentVersion: { select: { versionNo: true, publishedAt: true, content: true } },
    },
  });
  return p?.currentVersion
    ? {
        planId: p.id,
        hospitalId: p.hospitalId,
        versionNo: p.currentVersion.versionNo,
        publishedAt: p.currentVersion.publishedAt,
        content: p.currentVersion.content,
      }
    : null;
}

async function lastSessionValue(db: Db, patientId: string, hospitalId: string | null, field: string) {
  const s = await db.encounterSection.findFirst({
    where: {
      patientId,
      ...(hospitalId && { hospitalId }),
      sectionKey: 'session',
      encounter: { workspace: 'PSYCHOLOGY', status: 'SIGNED' },
    },
    orderBy: [{ encounter: { createdAt: 'desc' } }, { createdAt: 'desc' }],
    select: { content: true, encounter: { select: { signedAt: true } } },
  });
  const v = (s?.content as Record<string, unknown> | undefined)?.[field];
  return typeof v === 'string' ? { value: v, setOn: s?.encounter.signedAt ?? null } : null;
}

const nextFollowUp = async (db: Db, patientId: string) => {
  const f = await db.followUp.findFirst({
    where: { patientId, workspace: 'PSYCHOLOGY', status: { in: ['PLANNED', 'BOOKED'] } },
    orderBy: { dueDate: 'asc' },
    select: { dueDate: true },
  });
  return f?.dueDate ? f.dueDate.toISOString().slice(0, 10) : null;
};

route(psychRouter, {
  method: 'GET',
  path: '/patients/:patientId/summary',
  summary:
    'Psychology summary: outcome measures with reliable change, current treatment and safety plans, last disposition, next session, dropout risk',
  action: 'psych.read',
  resource: ['patient', 'params.patientId'],
  params: z.strictObject({ patientId: Id }),
  response: z.object({
    sessions: z.number().int(),
    outcomes: z.array(Outcome),
    treatmentPlan: PlanBrief,
    safetyPlan: PlanBrief,
    lastDisposition: z.string().nullable(),
    nextFollowUp: z.string().nullable(),
    dropoutRisk: z.boolean(),
  }),
  handler: async ({ db, actor, resource }) => {
    const patientId = resource?.patientId as string;
    const hospitalId = actor?.role === 'patient' ? null : (actor?.activeHospitalId ?? null);
    const [sessions, out, tp, sp, risk, follow, last] = await Promise.all([
      db.encounter.count({
        where: { patientId, workspace: 'PSYCHOLOGY', status: 'SIGNED', ...(hospitalId && { hospitalId }) },
      }),
      outcomes(db, patientId, hospitalId),
      currentPlan(db, 'treatment', patientId, hospitalId),
      currentPlan(db, 'safety', patientId, hospitalId),
      db.encounterSection.findFirst({
        where: {
          patientId,
          ...(hospitalId && { hospitalId }),
          sectionKey: 'risk',
          encounter: { workspace: 'PSYCHOLOGY', status: 'SIGNED' },
        },
        orderBy: [{ encounter: { createdAt: 'desc' } }, { createdAt: 'desc' }],
        select: { content: true },
      }),
      nextFollowUp(db, patientId),
      db.encounter.findFirst({
        where: { patientId, workspace: 'PSYCHOLOGY', status: 'SIGNED' },
        orderBy: { signedAt: 'desc' },
        select: { signedAt: true },
      }),
    ]);
    const disp = (risk?.content as Record<string, unknown> | undefined)?.['psych.riskDisposition'];
    const due = follow ? new Date(`${follow}T00:00:00Z`) : null;
    const strip = (p: Awaited<ReturnType<typeof currentPlan>>) =>
      p ? { planId: p.planId, versionNo: p.versionNo, publishedAt: p.publishedAt, content: p.content } : null;
    return {
      sessions,
      outcomes: out,
      treatmentPlan: strip(tp),
      safetyPlan: strip(sp),
      lastDisposition: typeof disp === 'string' ? disp : null,
      nextFollowUp: follow,
      dropoutRisk: !!due && due.getTime() < Date.now() - DAY && !(last?.signedAt && last.signedAt >= due),
    };
  },
});

route(psychRouter, {
  method: 'GET',
  path: '/me',
  summary:
    'My therapy: goals, homework (with my check-ins), progress measures, safety plan with crisis lines, next session',
  action: 'self.read',
  resource: 'self',
  response: z.object({
    goals: z.array(z.string()),
    modality: z.string().nullable(),
    sessionFrequency: z.string().nullable(),
    homework: z.object({ text: z.string(), setOn: IsoOpt, checkIn: z.enum(HOMEWORK_COMPLETION).nullable() }).nullable(),
    outcomes: z.array(Outcome),
    safetyPlan: z.object({ versionNo: z.number().int(), publishedAt: IsoOpt, content: SafetyContent }).nullable(),
    crisisLines: z.array(z.object({ name: z.string(), number: z.string() })),
    nextSession: z.string().nullable(),
  }),
  handler: async ({ db, actor }) => {
    const patientId = actor?.patientId as string;
    const [tp, sp, hw, out, next] = await Promise.all([
      currentPlan(db, 'treatment', patientId, null),
      currentPlan(db, 'safety', patientId, null),
      lastSessionValue(db, patientId, null, 'psych.homeworkSet'),
      outcomes(db, patientId, null),
      nextFollowUp(db, patientId),
    ]);
    const plan = tp?.content as TreatmentPlanContent | undefined;
    let checkIn: (typeof HOMEWORK_COMPLETION)[number] | null = null;
    if (hw?.setOn) {
      const c = await db.clinicalObservation.findFirst({
        where: { patientId, code: 'psych.homework', provenance: 'P4_PATIENT_REPORTED', effectiveAt: { gte: hw.setOn } },
        orderBy: { createdAt: 'desc' },
        select: { valueNumeric: true },
      });
      const v = c ? Number(c.valueNumeric) : null;
      checkIn = v === null ? null : v >= 100 ? 'DONE' : v > 0 ? 'PARTLY_DONE' : 'NOT_DONE';
    }
    return {
      goals: plan?.goals ?? [],
      modality: plan?.modality ?? null,
      sessionFrequency: plan?.sessionFrequency ?? null,
      homework: hw ? { text: hw.value, setOn: hw.setOn, checkIn } : null,
      outcomes: out,
      safetyPlan: sp
        ? { versionNo: sp.versionNo, publishedAt: sp.publishedAt, content: sp.content as SafetyPlanContent }
        : null,
      crisisLines: CRISIS_LINES.map((c) => ({ ...c })),
      nextSession: next,
    };
  },
});

route(psychRouter, {
  method: 'POST',
  path: '/me/homework',
  summary: 'Check in my homework — shown to my therapist as patient-reported',
  action: 'self.write',
  resource: 'self',
  body: z.strictObject({ status: z.enum(['NOT_DONE', 'PARTLY_DONE', 'DONE']) }),
  response: z.object({ recorded: z.literal(true) }),
  handler: async ({ db, actor, body }) => {
    const patientId = actor?.patientId as string;
    const tp = await currentPlan(db, 'treatment', patientId, null);
    const hw = await lastSessionValue(db, patientId, null, 'psych.homeworkSet');
    if (!tp || !hw) throw conflict('NO_HOMEWORK', 'There is no homework to check in yet');
    await db.clinicalObservation.create({
      data: {
        hospitalId: tp.hospitalId,
        patientId,
        codeSystem: 'LOCAL',
        code: 'psych.homework',
        display: 'Homework done (patient-reported)',
        valueNumeric: body.status === 'DONE' ? 100 : body.status === 'PARTLY_DONE' ? 50 : 0,
        unit: '%',
        effectiveAt: new Date(),
        provenance: 'P4_PATIENT_REPORTED',
        enteredBy: actor?.userId as string,
      },
    });
    return { recorded: true as const };
  },
});
