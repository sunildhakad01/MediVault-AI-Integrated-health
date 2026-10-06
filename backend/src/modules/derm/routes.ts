// /api/v1/derm — the Dermatology workspace (brief §7.2):
// - lesions: a lesion keeps one id (and label, L1, L2 …) across visits; each visit records one
//   observation of it on the body map (location with laterality, morphology, size …), editable
//   until the encounter is signed; a lesion is resolved, never deleted;
// - photographs are taken against a lesion (images module) and compared per lesion (two dated
//   images of the same lesion);
// - the clinician's summary: lesions with history, score trends (P2), UAS7 from the patient's
//   diary (P4), cumulative isotretinoin and phototherapy, next follow-up;
// - the patient: current treatment with where to apply it, photographs shown to them, score
//   trend, next visit, and the urticaria diary (P4).
import { z } from 'zod';
import type { Prisma, PrismaClient } from '@prisma/client';
import {
  applicationSiteLabel,
  BORDER,
  COLOUR,
  CONFIGURATION,
  COUNT_BANDS,
  DISTRIBUTION,
  lesionProblems,
  MORPHOLOGY,
  SECONDARY,
  SURFACE,
  type ApplicationSite,
  type LesionObservation,
} from '@medivault/clinical-core/derm';
import { DERM_MAP } from '@medivault/clinical-core/diagrams';
import {
  isotretinoinCumulative,
  phototherapyCumulative,
  uas7,
  ISOTRETINOIN_CUMULATIVE,
  PHOTOTHERAPY_CUMULATIVE,
  UAS7,
} from '@medivault/clinical-core/calc';
import { guardedRouter } from '../../platform/http/policy.ts';
import { DateOnly, Id, Iso, IsoOpt, route } from '../../platform/http/route.ts';
import { AppError, badRequest, conflict, notFound } from '../../platform/http/errors.ts';
import type { ActorContext } from '../../platform/authz/engine.ts';

export const dermRouter = guardedRouter('backend/src/modules/derm/routes.ts');

type Db = PrismaClient | Prisma.TransactionClient;
const DAY = 86_400_000;
const STALE = 'This lesion changed in another window. Reload to continue.';

// ── shapes ───────────────────────────────────────────────────────────────────

const ObservationBody = z.strictObject({
  view: z.string().trim().min(1).max(20),
  region: z.string().trim().min(1).max(40),
  side: z.enum(['LEFT', 'RIGHT', 'BILATERAL']).optional(),
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  morphology: z.enum(MORPHOLOGY),
  secondary: z.array(z.enum(SECONDARY)).max(SECONDARY.length).optional(),
  configuration: z.enum(CONFIGURATION).optional(),
  distribution: z.enum(DISTRIBUTION).optional(),
  lengthMm: z.number().positive().max(1000).optional(),
  widthMm: z.number().positive().max(1000).optional(),
  count: z.enum(COUNT_BANDS).optional(),
  colour: z.enum(COLOUR).optional(),
  border: z.enum(BORDER).optional(),
  surface: z.enum(SURFACE).optional(),
  induration: z.boolean().optional(),
  warm: z.boolean().optional(),
  tender: z.boolean().optional(),
  notes: z.string().trim().min(1).max(500).optional(),
});
type ObservationInput = z.infer<typeof ObservationBody>;

const ObservationOut = ObservationBody.extend({
  id: z.string(),
  encounterId: z.string(),
  at: Iso,
  version: z.number().int(),
  /** Still editable: its encounter is not signed. */
  editable: z.boolean(),
});
const LesionOut = z.object({
  id: z.string(),
  label: z.string(),
  region: z.string(),
  side: z.string().nullable(),
  site: z.string(),
  status: z.enum(['ACTIVE', 'RESOLVED']),
  firstSeenAt: Iso,
  resolvedAt: IsoOpt,
  version: z.number().int(),
  photos: z.number().int(),
  history: z.array(ObservationOut),
  /** This encounter's observation (encounter view only). */
  current: ObservationOut.nullable(),
});

const obsSelect = {
  id: true,
  encounterId: true,
  view: true,
  region: true,
  side: true,
  x: true,
  y: true,
  morphology: true,
  secondary: true,
  configuration: true,
  distribution: true,
  lengthMm: true,
  widthMm: true,
  countBand: true,
  colour: true,
  border: true,
  surface: true,
  induration: true,
  warm: true,
  tender: true,
  notes: true,
  version: true,
  encounter: { select: { createdAt: true, status: true } },
} as const satisfies Prisma.DermLesionObservationSelect;
type ObsRow = Prisma.DermLesionObservationGetPayload<{ select: typeof obsSelect }>;

const lesionSelect = {
  id: true,
  label: true,
  region: true,
  side: true,
  status: true,
  createdAt: true,
  resolvedAt: true,
  version: true,
  observations: { select: obsSelect, orderBy: { createdAt: 'asc' } },
} as const satisfies Prisma.DermLesionSelect;
type LesionRow = Prisma.DermLesionGetPayload<{ select: typeof lesionSelect }>;

const n = (v: Prisma.Decimal | null) => (v === null ? undefined : Number(v));
const opt = <T>(v: T | null) => (v === null ? undefined : v);
const obsView = (o: ObsRow): z.input<typeof ObservationOut> => ({
  id: o.id,
  encounterId: o.encounterId,
  at: o.encounter.createdAt,
  version: o.version,
  editable: o.encounter.status !== 'SIGNED',
  view: o.view,
  region: o.region,
  side: opt(o.side) as ObservationInput['side'],
  x: Number(o.x),
  y: Number(o.y),
  morphology: o.morphology as ObservationInput['morphology'],
  ...(o.secondary.length && { secondary: o.secondary as ObservationInput['secondary'] }),
  configuration: opt(o.configuration) as ObservationInput['configuration'],
  distribution: opt(o.distribution) as ObservationInput['distribution'],
  lengthMm: n(o.lengthMm),
  widthMm: n(o.widthMm),
  count: opt(o.countBand) as ObservationInput['count'],
  colour: opt(o.colour) as ObservationInput['colour'],
  border: opt(o.border) as ObservationInput['border'],
  surface: opt(o.surface) as ObservationInput['surface'],
  induration: opt(o.induration),
  warm: opt(o.warm),
  tender: opt(o.tender),
  notes: opt(o.notes),
});
const lesionView = (l: LesionRow, photos: number, encounterId: string | null): z.input<typeof LesionOut> => {
  const current = encounterId ? l.observations.find((o) => o.encounterId === encounterId) : undefined;
  return {
    id: l.id,
    label: l.label,
    region: l.region,
    side: l.side,
    site: applicationSiteLabel({ region: l.region, ...(l.side && { side: l.side as ApplicationSite['side'] }) }),
    status: l.status as 'ACTIVE' | 'RESOLVED',
    firstSeenAt: l.createdAt,
    resolvedAt: l.resolvedAt,
    version: l.version,
    photos,
    history: l.observations.map(obsView),
    current: current ? obsView(current) : null,
  };
};
const obsData = (b: ObservationInput) => ({
  view: b.view,
  region: b.region,
  side: b.side ?? null,
  x: b.x,
  y: b.y,
  morphology: b.morphology,
  secondary: b.secondary ?? [],
  configuration: b.configuration ?? null,
  distribution: b.distribution ?? null,
  lengthMm: b.lengthMm ?? null,
  widthMm: b.widthMm ?? null,
  countBand: b.count ?? null,
  colour: b.colour ?? null,
  border: b.border ?? null,
  surface: b.surface ?? null,
  induration: b.induration ?? null,
  warm: b.warm ?? null,
  tender: b.tender ?? null,
  notes: b.notes ?? null,
});
function assertObservation(b: ObservationInput) {
  const problems = lesionProblems(b as LesionObservation);
  if (problems.length) throw new AppError(422, 'LESION_INVALID', problems[0] as string, { problems });
}

// ── facts ────────────────────────────────────────────────────────────────────

async function encounterFor(db: Db, encounterId: string, actor: ActorContext | null, open = true) {
  const e = await db.encounter.findUnique({
    where: { id: encounterId },
    select: { id: true, hospitalId: true, patientId: true, clinicianId: true, workspace: true, status: true },
  });
  if (!e || e.clinicianId !== actor?.doctorId) throw notFound('Encounter');
  if (e.workspace !== 'DERMATOLOGY')
    throw conflict('NOT_DERMATOLOGY', 'Lesions are recorded in a dermatology encounter');
  if (open && e.status === 'SIGNED') throw conflict('ENCOUNTER_SIGNED', 'This encounter is signed');
  return e;
}
type Enc = Awaited<ReturnType<typeof encounterFor>>;

async function lesionsOf(db: Db, patientId: string, hospitalId: string | null, encounterId: string | null) {
  const [rows, photos] = await Promise.all([
    db.dermLesion.findMany({
      where: { patientId, ...(hospitalId && { hospitalId }) },
      orderBy: { createdAt: 'asc' },
      select: lesionSelect,
      take: 200,
    }),
    db.clinicalImage.groupBy({
      by: ['lesionId'],
      where: { patientId, deletedAt: null, lesionId: { not: null } },
      _count: { _all: true },
    }),
  ]);
  const count = new Map(photos.map((p) => [p.lesionId, p._count._all]));
  return rows.map((l) => lesionView(l, count.get(l.id) ?? 0, encounterId));
}

async function lesionIn(db: Db, e: Enc, lesionId: string) {
  const l = await db.dermLesion.findUnique({
    where: { id: lesionId },
    select: { id: true, hospitalId: true, patientId: true, status: true, version: true },
  });
  if (!l || l.patientId !== e.patientId || l.hospitalId !== e.hospitalId) throw notFound('Lesion');
  return l;
}

const EncounterParams = z.strictObject({ encounterId: z.uuid() });
const LesionParams = z.strictObject({ encounterId: z.uuid(), lesionId: z.uuid() });
const EncounterLesionsOut = z.object({ editable: z.boolean(), lesions: z.array(LesionOut) });

const encounterLesions = async (db: Db, e: Enc & { status: string }) => ({
  editable: e.status !== 'SIGNED',
  lesions: await lesionsOf(db, e.patientId, e.hospitalId, e.id),
});

// ── clinician: lesions inside a dermatology encounter ────────────────────────

route(dermRouter, {
  method: 'GET',
  path: '/encounters/:encounterId/lesions',
  summary: "The patient's lesions at this hospital with their history, and what this encounter recorded",
  action: 'derm.write',
  resource: ['encounter', 'params.encounterId'],
  params: EncounterParams,
  response: EncounterLesionsOut,
  handler: async ({ db, actor, params }) =>
    encounterLesions(db, await encounterFor(db, params.encounterId, actor, false)),
});

route(dermRouter, {
  method: 'POST',
  path: '/encounters/:encounterId/lesions',
  summary: 'Record a new lesion (it gets the next label, L1, L2 …) with its first observation',
  action: 'derm.write',
  resource: ['encounter', 'params.encounterId'],
  idempotent: true,
  params: EncounterParams,
  body: ObservationBody,
  response: EncounterLesionsOut,
  handler: async ({ db, actor, params, body }) => {
    const e = await encounterFor(db, params.encounterId, actor);
    assertObservation(body);
    // Labels are allocated one at a time per patient and hospital.
    await db.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`derm-label:${e.hospitalId}:${e.patientId}`}))::text`;
    const existing = await db.dermLesion.count({ where: { hospitalId: e.hospitalId, patientId: e.patientId } });
    const lesion = await db.dermLesion.create({
      data: {
        hospitalId: e.hospitalId,
        patientId: e.patientId,
        label: `L${existing + 1}`,
        region: body.region,
        side: body.side ?? null,
        firstEncounterId: e.id,
        createdBy: actor?.userId as string,
      },
      select: { id: true },
    });
    await db.dermLesionObservation.create({
      data: {
        ...obsData(body),
        lesionId: lesion.id,
        encounterId: e.id,
        hospitalId: e.hospitalId,
        patientId: e.patientId,
        observedBy: actor?.userId as string,
      },
    });
    return encounterLesions(db, e);
  },
});

route(dermRouter, {
  method: 'PUT',
  path: '/encounters/:encounterId/lesions/:lesionId',
  summary: "Record or correct this encounter's observation of an existing lesion (optimistic version when correcting)",
  action: 'derm.write',
  resource: ['encounter', 'params.encounterId'],
  params: LesionParams,
  body: ObservationBody.extend({ version: z.number().int().min(1).optional() }),
  status: 200,
  response: EncounterLesionsOut,
  handler: async ({ db, actor, params, body: { version, ...body } }) => {
    const e = await encounterFor(db, params.encounterId, actor);
    const l = await lesionIn(db, e, params.lesionId);
    if (l.status === 'RESOLVED') throw conflict('LESION_RESOLVED', 'This lesion is resolved');
    assertObservation(body);
    const mine = await db.dermLesionObservation.findUnique({
      where: { lesionId_encounterId: { lesionId: l.id, encounterId: e.id } },
      select: { id: true, version: true },
    });
    if (mine) {
      if (version !== mine.version) throw conflict('VERSION_CONFLICT', STALE, { currentVersion: mine.version });
      const { count } = await db.dermLesionObservation.updateMany({
        where: { id: mine.id, version: mine.version },
        data: { ...obsData(body), observedBy: actor?.userId as string, version: { increment: 1 } },
      });
      if (!count) throw conflict('VERSION_CONFLICT', STALE);
    } else {
      await db.dermLesionObservation.create({
        data: {
          ...obsData(body),
          lesionId: l.id,
          encounterId: e.id,
          hospitalId: e.hospitalId,
          patientId: e.patientId,
          observedBy: actor?.userId as string,
        },
      });
    }
    // The lesion's location is where it was last seen.
    await db.dermLesion.update({
      where: { id: l.id },
      data: { region: body.region, side: body.side ?? null, version: { increment: 1 } },
    });
    return encounterLesions(db, e);
  },
});

route(dermRouter, {
  method: 'POST',
  path: '/encounters/:encounterId/lesions/:lesionId/resolve',
  summary: 'Mark a lesion resolved in this encounter (it stays in the record with its history)',
  action: 'derm.write',
  resource: ['encounter', 'params.encounterId'],
  idempotent: true,
  params: LesionParams,
  body: z.strictObject({ version: z.number().int().min(1) }),
  status: 200,
  response: EncounterLesionsOut,
  handler: async ({ db, actor, params, body }) => {
    const e = await encounterFor(db, params.encounterId, actor);
    const l = await lesionIn(db, e, params.lesionId);
    if (l.status === 'RESOLVED') throw conflict('LESION_RESOLVED', 'This lesion is already resolved');
    const { count } = await db.dermLesion.updateMany({
      where: { id: l.id, version: body.version, status: 'ACTIVE' },
      data: { status: 'RESOLVED', resolvedAt: new Date(), resolvedEncounterId: e.id, version: { increment: 1 } },
    });
    if (!count) throw conflict('VERSION_CONFLICT', STALE);
    return encounterLesions(db, e);
  },
});

// ── photographs of one lesion, for comparison ────────────────────────────────

const PhotoOut = z.object({
  id: z.string(),
  capturedAt: Iso,
  imageType: z.string(),
  region: z.string(),
  laterality: z.string(),
  sequence: z.number().int(),
  encounterId: z.string().nullable(),
});

route(dermRouter, {
  method: 'GET',
  path: '/patients/:patientId/lesions/:lesionId/photos',
  summary:
    'Photographs of one lesion oldest first, with a default comparison (first and latest dates) — patients: those shown to them',
  action: 'photos.read',
  resource: ['patient', 'params.patientId'],
  params: z.strictObject({ patientId: Id, lesionId: z.uuid() }),
  response: z.object({
    lesion: z.object({ id: z.string(), label: z.string(), site: z.string(), status: z.string() }),
    photos: z.array(PhotoOut),
    compare: z.object({ before: PhotoOut, after: PhotoOut }).nullable(),
  }),
  handler: async ({ db, actor, resource, params }) => {
    const patientId = resource?.patientId as string;
    const l = await db.dermLesion.findFirst({
      where: { id: params.lesionId, patientId },
      select: { id: true, label: true, region: true, side: true, status: true },
    });
    if (!l) throw notFound('Lesion');
    const photos = await db.clinicalImage.findMany({
      where: {
        patientId,
        lesionId: l.id,
        deletedAt: null,
        ...(actor?.role === 'patient' && { showToPatient: true }),
      },
      orderBy: [{ capturedAt: 'asc' }, { sequence: 'asc' }],
      take: 200,
      select: {
        id: true,
        capturedAt: true,
        imageType: true,
        region: true,
        laterality: true,
        sequence: true,
        encounterId: true,
      },
    });
    // Compare two different dates: the first photograph and the latest one taken on a later day.
    const first = photos[0];
    const day = (d: Date) => d.toISOString().slice(0, 10);
    const later = first ? [...photos].reverse().find((p) => day(p.capturedAt) !== day(first.capturedAt)) : undefined;
    return {
      lesion: {
        id: l.id,
        label: l.label,
        site: applicationSiteLabel({ region: l.region, ...(l.side && { side: l.side as ApplicationSite['side'] }) }),
        status: l.status,
      },
      photos,
      compare: first && later ? { before: first, after: later } : null,
    };
  },
});

// ── summary: lesions, scores, diary, cumulative exposure, follow-up ──────────

const SCORES = [
  ['derm.pasi', 'PASI'],
  ['derm.easi', 'EASI'],
  ['derm.scorad', 'SCORAD'],
  ['derm.bsa', 'BSA %'],
  ['derm.ihs4', 'IHS4'],
  ['derm.salt', 'SALT %'],
  ['derm.napsi', 'NAPSI'],
  ['derm.vasi', 'VASI'],
  ['derm.masi', 'MASI'],
  ['derm.mmasi', 'mMASI'],
] as const;
const UAS_DAY = 'derm.uasDay';

const ScoreTrend = z.object({
  code: z.string(),
  label: z.string(),
  points: z.array(z.object({ at: Iso, value: z.number() })),
});
const Uas7Out = z.object({
  value: z.number().nullable(),
  from: z.string().nullable(),
  to: z.string().nullable(),
  /** Days logged in the last 7 (UAS7 needs all seven). */
  daysLogged: z.number().int(),
  calc: z.string(),
});
const SummaryOut = z.object({
  lesions: z.array(LesionOut),
  scores: z.array(ScoreTrend),
  uas7: Uas7Out,
  isotretinoin: z
    .object({ totalMg: z.number(), mgPerKg: z.number().nullable(), weightKg: z.number().nullable(), calc: z.string() })
    .nullable(),
  phototherapyJcm2: z.object({ value: z.number(), calc: z.string() }).nullable(),
  nextFollowUp: z.string().nullable(),
  visits: z.number().int(),
});

async function scoreTrends(db: Db, patientId: string, hospitalId: string | null) {
  const obs = await db.clinicalObservation.findMany({
    where: {
      patientId,
      ...(hospitalId && { hospitalId }),
      recordVersionId: { not: null },
      encounter: { workspace: 'DERMATOLOGY', status: 'SIGNED' },
      code: { in: SCORES.map(([c]) => c) },
    },
    orderBy: [{ effectiveAt: 'asc' }, { createdAt: 'asc' }],
    take: 2000,
    select: { code: true, valueNumeric: true, effectiveAt: true, encounterId: true },
  });
  // One point per encounter: its latest signed version.
  const latest = new Map<string, (typeof obs)[number]>();
  for (const o of obs) if (o.valueNumeric !== null) latest.set(`${o.encounterId}|${o.code}`, o);
  return SCORES.map(([code, label]) => ({
    code,
    label,
    points: [...latest.values()]
      .filter((o) => o.code === code)
      .map((o) => ({ at: o.effectiveAt, value: Number(o.valueNumeric) })),
  })).filter((s) => s.points.length);
}

const istToday = () => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);
const atNoonIst = (date: string) => new Date(`${date}T06:30:00Z`);
const dateOf = (d: Date) => new Date(d.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10);
const shift = (date: string, days: number) => new Date(Date.parse(date) + days * DAY).toISOString().slice(0, 10);

/** Daily diary entries (latest per day) and UAS7 over the seven days ending today. */
async function diary(db: Db, patientId: string) {
  const rows = await db.clinicalObservation.findMany({
    where: { patientId, code: UAS_DAY, provenance: 'P4_PATIENT_REPORTED' },
    orderBy: [{ effectiveAt: 'asc' }, { createdAt: 'asc' }],
    take: 400,
    select: { effectiveAt: true, valueText: true },
  });
  const byDay = new Map<string, { wheals: number; itch: number }>();
  for (const r of rows) {
    const [w, i] = (r.valueText ?? '').split(',').map(Number);
    if (Number.isInteger(w) && Number.isInteger(i))
      byDay.set(dateOf(r.effectiveAt), { wheals: w as number, itch: i as number });
  }
  const to = istToday();
  const week = Array.from({ length: 7 }, (_, k) => shift(to, k - 6));
  const days = week.map((d) => byDay.get(d)).filter((d): d is { wheals: number; itch: number } => !!d);
  const r = days.length === 7 ? uas7(days) : null;
  return {
    entries: [...byDay.entries()].map(([date, v]) => ({ date, ...v })).slice(-28),
    uas7: {
      value: r?.ok ? r.value : null,
      from: r?.ok ? (week[0] as string) : null,
      to: r?.ok ? to : null,
      daysLogged: days.length,
      calc: `calc:${UAS7.id}@${UAS7.version}`,
    },
  };
}

/** Cumulative isotretinoin from issued prescriptions (mg doses with a frequency and duration). */
async function isotretinoinTotal(db: Db, patientId: string) {
  const items = await db.prescriptionItem.findMany({
    where: {
      drugText: { contains: 'isotretinoin', mode: 'insensitive' },
      prescription: { patientId, status: 'ISSUED', deletedAt: null },
    },
    select: { dose: true, doseUnit: true, timesPerDay: true, durationDays: true },
    take: 200,
  });
  const courses = items
    .filter((i) => i.dose !== null && i.doseUnit?.toLowerCase() === 'mg' && i.timesPerDay && i.durationDays)
    .map((i) => ({ dailyMg: Number(i.dose) * (i.timesPerDay as number), days: i.durationDays as number }));
  if (!courses.length) return null;
  const weight = await db.clinicalObservation.findFirst({
    where: { patientId, codeSystem: 'LOINC', code: '29463-7', recordVersionId: { not: null } },
    orderBy: { effectiveAt: 'desc' },
    select: { valueNumeric: true },
  });
  const w = weight?.valueNumeric != null ? Number(weight.valueNumeric) : null;
  const totalMg = courses.reduce((s, c) => s + c.dailyMg * c.days, 0);
  const r = w !== null ? isotretinoinCumulative(courses, w) : null;
  return {
    totalMg,
    mgPerKg: r?.ok ? Math.round(r.value.mgPerKg * 10) / 10 : null,
    weightKg: w,
    calc: `calc:${ISOTRETINOIN_CUMULATIVE.id}@${ISOTRETINOIN_CUMULATIVE.version}`,
  };
}

/** Cumulative phototherapy from the latest signed history (per-modality cumulative doses). */
async function phototherapyTotal(db: Db, patientId: string, hospitalId: string | null) {
  const s = await db.encounterSection.findFirst({
    where: {
      patientId,
      ...(hospitalId && { hospitalId }),
      sectionKey: 'intake',
      encounter: { workspace: 'DERMATOLOGY', status: 'SIGNED' },
    },
    orderBy: [{ encounter: { createdAt: 'desc' } }, { createdAt: 'desc' }],
    select: { content: true },
  });
  const rows = ((s?.content as Record<string, unknown> | null)?.['derm.phototherapyHistory'] ?? []) as Array<{
    cumulativeJcm2?: number;
  }>;
  const doses = rows.filter((r) => typeof r.cumulativeJcm2 === 'number');
  if (!doses.length) return null;
  const r = phototherapyCumulative(doses.map((d) => ({ dose: d.cumulativeJcm2 as number, unit: 'J/cm2' as const })));
  return r.ok
    ? {
        value: Math.round(r.value * 10) / 10,
        calc: `calc:${PHOTOTHERAPY_CUMULATIVE.id}@${PHOTOTHERAPY_CUMULATIVE.version}`,
      }
    : null;
}

const nextFollowUp = async (db: Db, patientId: string) => {
  const f = await db.followUp.findFirst({
    where: { patientId, workspace: 'DERMATOLOGY', status: { in: ['PLANNED', 'BOOKED'] } },
    orderBy: { dueDate: 'asc' },
    select: { dueDate: true },
  });
  return f ? f.dueDate.toISOString().slice(0, 10) : null;
};

route(dermRouter, {
  method: 'GET',
  path: '/patients/:patientId/summary',
  summary:
    'Dermatology progress: lesions with history, score trends, UAS7 from the patient diary, cumulative isotretinoin and phototherapy, next follow-up',
  action: 'derm.read',
  resource: ['patient', 'params.patientId'],
  params: z.strictObject({ patientId: Id }),
  response: SummaryOut,
  handler: async ({ db, actor, resource }) => {
    const patientId = resource?.patientId as string;
    const hospitalId = actor?.role === 'patient' ? null : (actor?.activeHospitalId ?? null);
    const [lesions, scores, d, iso, photo, follow, visits] = await Promise.all([
      lesionsOf(db, patientId, hospitalId, null),
      scoreTrends(db, patientId, hospitalId),
      diary(db, patientId),
      isotretinoinTotal(db, patientId),
      phototherapyTotal(db, patientId, hospitalId),
      nextFollowUp(db, patientId),
      db.encounter.count({
        where: { patientId, workspace: 'DERMATOLOGY', status: 'SIGNED', ...(hospitalId && { hospitalId }) },
      }),
    ]);
    return {
      lesions,
      scores,
      uas7: d.uas7,
      isotretinoin: iso,
      phototherapyJcm2: photo,
      nextFollowUp: follow,
      visits,
    };
  },
});

// ── the patient: treatment with where to apply it, photographs, scores, diary ─

const MeItem = z.object({
  medicine: z.string(),
  category: z.enum(['TOPICAL', 'SYSTEMIC']).nullable(),
  sites: z.array(z.object({ region: z.string(), side: z.string().nullable(), label: z.string() })),
  how: z.string(),
  duration: z.string().nullable(),
  instructions: z.string().nullable(),
  taper: z.string().nullable(),
});
const MeOut = z.object({
  treatment: z
    .object({
      prescriptionId: z.string(),
      issuedAt: IsoOpt,
      items: z.array(MeItem),
      advice: z.array(z.object({ heading: z.string(), text: z.string() })),
    })
    .nullable(),
  /** Regions to shade on the application map (topicals of the current treatment). */
  applicationMap: z.array(z.object({ region: z.string(), side: z.string().nullable() })),
  photos: z.array(
    z.object({
      id: z.string(),
      capturedAt: Iso,
      lesionId: z.string().nullable(),
      lesionLabel: z.string().nullable(),
      imageType: z.string(),
    }),
  ),
  scores: z.array(ScoreTrend),
  diary: z.object({
    entries: z.array(z.object({ date: z.string(), wheals: z.number().int(), itch: z.number().int() })),
    uas7: Uas7Out,
    loggedToday: z.boolean(),
  }),
  nextFollowUp: z.string().nullable(),
});

const ADVICE_HEADINGS: Record<string, string> = {
  skincare: 'Skin care',
  sunscreen: 'Sun protection',
  bathing: 'Bathing',
  moisturisation: 'Moisturising',
  triggers: 'Triggers to avoid',
  warningSigns: 'When to seek help',
};

route(dermRouter, {
  method: 'GET',
  path: '/me',
  summary: 'My skin treatment (where to apply each medicine), my photographs, score trend, diary and next visit',
  action: 'self.read',
  resource: 'self',
  response: MeOut,
  handler: async ({ db, actor }) => {
    const patientId = actor?.patientId as string;
    const [rx, photos, scores, d, follow] = await Promise.all([
      db.prescription.findFirst({
        where: { patientId, status: 'ISSUED', template: 'DERMATOLOGY', deletedAt: null },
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
              durationDays: true,
              instructions: true,
              timing: true,
              category: true,
              applicationSites: true,
              taper: true,
            },
          },
        },
      }),
      db.clinicalImage.findMany({
        where: { patientId, deletedAt: null, showToPatient: true },
        orderBy: { capturedAt: 'asc' },
        take: 200,
        select: { id: true, capturedAt: true, lesionId: true, imageType: true },
      }),
      scoreTrends(db, patientId, null),
      diary(db, patientId),
      nextFollowUp(db, patientId),
    ]);
    const labels = new Map(
      (
        await db.dermLesion.findMany({
          where: {
            patientId,
            id: { in: photos.map((p) => p.lesionId).filter((x): x is string => !!x && /^[0-9a-f-]{36}$/.test(x)) },
          },
          select: { id: true, label: true },
        })
      ).map((l) => [l.id, l.label]),
    );
    const items = (rx?.items ?? []).map((it) => {
      const sites = (
        (Array.isArray(it.applicationSites) ? it.applicationSites : []) as unknown as ApplicationSite[]
      ).map((s) => ({ region: s.region, side: s.side ?? null, label: applicationSiteLabel(s) }));
      const how = [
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
        .join(', ');
      return {
        medicine: [it.drugText, it.strength, it.form].filter(Boolean).join(' '),
        category: (it.category as 'TOPICAL' | 'SYSTEMIC' | null) ?? null,
        sites,
        how,
        duration: it.durationDays ? `${it.durationDays} day${it.durationDays > 1 ? 's' : ''}` : null,
        instructions: it.instructions,
        taper: it.taper,
      };
    });
    const advice = Object.entries(
      ((rx?.templateData as { advice?: Record<string, string> } | null)?.advice ?? {}) as Record<string, string>,
    ).map(([k, text]) => ({ heading: ADVICE_HEADINGS[k] ?? k, text }));
    const seen = new Set<string>();
    const applicationMap = items
      .filter((i) => i.category === 'TOPICAL')
      .flatMap((i) => i.sites)
      .filter((s) => {
        const k = `${s.region}|${s.side ?? ''}`;
        if (seen.has(k) || !DERM_MAP.regions.some((r) => r.id === s.region)) return false;
        seen.add(k);
        return true;
      })
      .map(({ region, side }) => ({ region, side }));
    return {
      treatment: rx ? { prescriptionId: rx.id, issuedAt: rx.issuedAt, items, advice } : null,
      applicationMap,
      photos: photos.map((p) => ({ ...p, lesionLabel: (p.lesionId && labels.get(p.lesionId)) ?? null })),
      scores,
      diary: { entries: d.entries, uas7: d.uas7, loggedToday: d.entries.some((e) => e.date === istToday()) },
      nextFollowUp: follow,
    };
  },
});

route(dermRouter, {
  method: 'POST',
  path: '/me/diary',
  summary:
    'Log my hives for a day (wheals 0–3, itch 0–3) — shown to my dermatologist as patient-reported UAS7 (today or the last 6 days)',
  action: 'self.write',
  resource: 'self',
  body: z.strictObject({
    date: DateOnly.optional(),
    wheals: z.number().int().min(0).max(3),
    itch: z.number().int().min(0).max(3),
  }),
  response: Uas7Out,
  handler: async ({ db, actor, body }) => {
    const patientId = actor?.patientId as string;
    const care = await db.encounter.findFirst({
      where: { patientId, workspace: 'DERMATOLOGY' },
      orderBy: { createdAt: 'desc' },
      select: { hospitalId: true },
    });
    if (!care) throw conflict('NO_DERMATOLOGY_CARE', 'You can keep this diary once you have seen a dermatologist');
    const date = body.date ?? istToday();
    const days = (Date.parse(istToday()) - Date.parse(date)) / DAY;
    if (days < 0 || days > 6) throw badRequest('Log today or one of the last 6 days');
    await db.clinicalObservation.create({
      data: {
        hospitalId: care.hospitalId,
        patientId,
        codeSystem: 'LOCAL',
        code: UAS_DAY,
        display: 'Urticaria activity, daily (patient-reported)',
        valueNumeric: body.wheals + body.itch,
        valueText: `${body.wheals},${body.itch}`,
        unit: '{score}',
        effectiveAt: atNoonIst(date),
        provenance: 'P4_PATIENT_REPORTED',
        enteredBy: actor?.userId as string,
      },
    });
    return (await diary(db, patientId)).uas7;
  },
});
