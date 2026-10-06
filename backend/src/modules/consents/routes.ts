// /api/v1/consents — the patient's consent grants (brief §3.4): grant to a
// doctor or a hospital care team, narrow/extend (a new grant supersedes the old),
// revoke (effective on the grantee's next request), the append-only history, a
// yes/no check for doctors, and the clinical summary for a treating clinician —
// where each section is shown only if the patient's consent covers its category.
import { z } from 'zod';
import type { ConsentCategory, Prisma } from '@prisma/client';
import { guardedRouter } from '../../platform/http/policy.ts';
import { cursorArgs, Id, Iso, IsoOpt, page, route } from '../../platform/http/route.ts';
import { badRequest, conflict, notFound } from '../../platform/http/errors.ts';
import { consentedPatientIds, type ActorContext } from '../../platform/authz/engine.ts';
import {
  ALL_CATEGORIES,
  ConsentInputError,
  grantConsent,
  grantStatus,
  PURPOSES,
  replaceConsent,
  revokeConsent,
  validateCategories,
} from '../../platform/consent/grants.ts';
import { notifyUser } from '../../platform/outbox/outbox.ts';

export const consentsRouter = guardedRouter('backend/src/modules/consents/routes.ts');

const Category = z.enum(ALL_CATEGORIES as [ConsentCategory, ...ConsentCategory[]]);
const Purpose = z.enum(PURPOSES as [string, ...string[]]);
const Future = z.iso.datetime({ offset: true }).refine((v) => new Date(v) > new Date(), 'must be in the future');

const Grant = z.object({
  id: z.string(),
  status: z.enum(['active', 'expired', 'revoked']),
  grantedToType: z.enum(['doctor', 'hospital']),
  doctor: z.object({ id: z.string(), fullName: z.string(), specialization: z.string().nullable() }).nullable(),
  hospital: z.object({ id: z.string(), name: z.string() }).nullable(),
  categories: z.array(z.string()),
  purpose: z.string(),
  grantedAt: Iso,
  validFrom: Iso,
  expiresAt: IsoOpt,
  revokedAt: IsoOpt,
  revokeReason: z.string().nullable(),
});

type GrantRow = Prisma.ConsentGrantGetPayload<object>;
async function present(db: Prisma.TransactionClient, grants: GrantRow[]) {
  const userIds = [...new Set(grants.map((g) => g.granteeUserId).filter((x): x is string => !!x))];
  const hospitalIds = [...new Set(grants.map((g) => g.granteeHospitalId).filter((x): x is string => !!x))];
  const [doctors, hospitals] = await Promise.all([
    db.doctor.findMany({
      where: { userId: { in: userIds } },
      select: { id: true, userId: true, fullName: true, specialization: true },
    }),
    db.hospital.findMany({ where: { id: { in: hospitalIds } }, select: { id: true, name: true } }),
  ]);
  return grants.map((g) => {
    const d = doctors.find((x) => x.userId === g.granteeUserId);
    return {
      id: g.id,
      status: grantStatus(g) as 'active' | 'expired' | 'revoked',
      grantedToType: g.granteeHospitalId ? ('hospital' as const) : ('doctor' as const),
      doctor: d ? { id: d.id, fullName: d.fullName, specialization: d.specialization } : null,
      hospital: hospitals.find((h) => h.id === g.granteeHospitalId) ?? null,
      categories: g.categories,
      purpose: g.purpose,
      grantedAt: g.grantedAt,
      validFrom: g.validFrom,
      expiresAt: g.validUntil,
      revokedAt: g.revokedAt,
      revokeReason: g.revokeReason,
    };
  });
}

const asInput = (fn: () => unknown) => {
  try {
    return fn();
  } catch (err) {
    if (err instanceof ConsentInputError) throw badRequest(err.message);
    throw err;
  }
};

route(consentsRouter, {
  method: 'GET',
  path: '/',
  summary: 'My consent grants, newest first (history included)',
  action: 'self.read',
  resource: 'self',
  paginated: true,
  response: z.array(Grant),
  handler: async ({ db, actor, page: p }) => {
    const rows = await db.consentGrant.findMany({
      where: { patientId: actor?.patientId as string },
      orderBy: [{ grantedAt: 'desc' }, { id: 'desc' }],
      ...cursorArgs(p),
    });
    return page(await present(db, rows), p.take);
  },
});

route(consentsRouter, {
  method: 'GET',
  path: '/events',
  summary: 'My append-only consent history',
  action: 'self.read',
  resource: 'self',
  paginated: true,
  response: z.array(
    z.object({
      id: z.string(),
      grantId: z.string(),
      type: z.string(),
      actorUserId: z.string(),
      details: z.unknown(),
      occurredAt: Iso,
    }),
  ),
  handler: async ({ db, actor, page: p }) => {
    const rows = await db.consentEvent.findMany({
      where: { patientId: actor?.patientId as string },
      orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
      select: { id: true, grantId: true, type: true, actorUserId: true, details: true, occurredAt: true },
      ...cursorArgs(p),
    });
    return page(rows, p.take);
  },
});

route(consentsRouter, {
  method: 'POST',
  path: '/',
  summary: 'Grant a doctor or a hospital care team access to my records',
  action: 'self.write',
  resource: 'self',
  idempotent: true,
  body: z
    .strictObject({
      doctorId: Id.optional(),
      hospitalId: Id.optional(),
      categories: z.array(Category).min(1).max(ALL_CATEGORIES.length).optional(),
      purpose: Purpose.default('TREATMENT'),
      expiresAt: Future.optional(),
    })
    .refine((b) => !b.doctorId !== !b.hospitalId, 'Give exactly one of doctorId or hospitalId'),
  response: Grant,
  handler: async ({ db, actor, body }) => {
    let granteeUserId: string | null = null;
    if (body.doctorId) {
      const d = await db.doctor.findUnique({ where: { id: body.doctorId }, select: { userId: true } });
      if (!d?.userId) throw notFound('Doctor');
      granteeUserId = d.userId;
    } else {
      const h = await db.hospital.findUnique({ where: { id: body.hospitalId as string }, select: { status: true } });
      if (h?.status !== 'approved') throw notFound('Hospital');
    }
    const grant = await grantConsent(db, {
      patientId: actor?.patientId as string,
      granteeUserId,
      granteeHospitalId: body.hospitalId ?? null,
      categories: asInput(() => validateCategories(body.categories)) as ConsentCategory[],
      purpose: body.purpose as (typeof PURPOSES)[number],
      validUntil: body.expiresAt ? new Date(body.expiresAt) : null,
      actorUserId: actor?.userId as string,
    });
    if (granteeUserId) {
      await notifyUser(db, {
        userId: granteeUserId,
        type: 'consent',
        title: 'Patient granted access',
        message: 'A patient granted you access to their medical records.',
        metadata: { consentId: grant.id },
      });
    }
    const [shown] = await present(db, [grant]);
    return shown;
  },
});

route(consentsRouter, {
  method: 'PUT',
  path: '/:id',
  summary: 'Narrow or extend a grant (a new grant supersedes it; history kept)',
  action: 'self.write',
  resource: ['consent_grant', 'params.id'],
  params: z.strictObject({ id: Id }),
  body: z
    .strictObject({
      categories: z.array(Category).min(1).max(ALL_CATEGORIES.length).optional(),
      expiresAt: Future.nullable().optional(),
    })
    .refine((b) => b.categories !== undefined || b.expiresAt !== undefined, 'Nothing to change'),
  response: Grant,
  handler: async ({ db, actor, params, body }) => {
    const changes = {
      ...(body.categories && { categories: asInput(() => validateCategories(body.categories)) as ConsentCategory[] }),
      ...(body.expiresAt !== undefined && { validUntil: body.expiresAt ? new Date(body.expiresAt) : null }),
    };
    const next = await replaceConsent(db, params.id, actor?.patientId as string, actor?.userId as string, changes);
    if (!next) throw conflict('NOT_ACTIVE', 'This consent is no longer active');
    const [shown] = await present(db, [next]);
    return shown;
  },
});

route(consentsRouter, {
  method: 'POST',
  path: '/:id/revoke',
  summary: 'Revoke a grant (effective on the grantee’s next request)',
  action: 'self.write',
  resource: ['consent_grant', 'params.id'],
  params: z.strictObject({ id: Id }),
  body: z.strictObject({ reason: z.string().trim().max(500).optional() }),
  status: 200,
  response: Grant,
  handler: async ({ db, actor, params, body }) => {
    const revoked = await revokeConsent(
      db,
      params.id,
      actor?.patientId as string,
      actor?.userId as string,
      body.reason || 'revoked by patient',
    );
    if (!revoked) throw conflict('NOT_ACTIVE', 'This consent is already revoked');
    const [shown] = await present(db, [revoked]);
    return shown;
  },
});

route(consentsRouter, {
  method: 'GET',
  path: '/check/:patientId',
  summary: 'Does the signed-in doctor hold an active consent for this patient? (yes/no)',
  action: 'consent.check',
  resource: 'none',
  params: z.strictObject({ patientId: Id }),
  response: z.object({ hasConsent: z.boolean() }),
  handler: async ({ db, actor, params }) => {
    const allowed = await consentedPatientIds(db, actor as ActorContext, 'ENCOUNTERS', [params.patientId]);
    return { hasConsent: allowed.has(params.patientId) };
  },
});

const SummaryList = <T extends z.ZodType>(item: T) => z.object({ shown: z.boolean(), items: z.array(item) });

route(consentsRouter, {
  method: 'GET',
  path: '/summary/:patientId',
  summary: 'Clinical summary for a treating clinician — each section only if consent covers its category',
  action: 'encounter.read',
  resource: ['patient', 'params.patientId'],
  params: z.strictObject({ patientId: Id }),
  response: z.object({
    patient: z.object({
      id: z.string(),
      uniquePatientId: z.string(),
      fullName: z.string(),
      dob: z.string().nullable(),
      gender: z.string().nullable(),
      bloodGroup: z.string().nullable(),
    }),
    flags: z.array(z.object({ level: z.enum(['critical', 'warning', 'info']), label: z.string() })),
    allergies: z.array(z.string()),
    chronicConditions: z.array(z.string()),
    currentMedications: z.array(z.string()),
    recentAppointments: SummaryList(
      z.object({
        id: z.string(),
        startsAt: Iso,
        status: z.string(),
        reason: z.string().nullable(),
        doctor: z.string().nullable(),
      }),
    ),
    recentPrescriptions: SummaryList(z.object({ id: z.string(), createdAt: Iso, medicines: z.unknown() })),
    recentLabReports: SummaryList(z.object({ id: z.string(), testName: z.string().nullable(), createdAt: Iso })),
    vaultRecords: SummaryList(z.object({ id: z.string(), title: z.string(), category: z.string(), createdAt: Iso })),
  }),
  handler: async ({ db, actor, resource }) => {
    const patientId = resource?.patientId as string;
    const may = async (c: ConsentCategory) =>
      (await consentedPatientIds(db, actor as ActorContext, c, [patientId])).has(patientId);
    const [rx, lab, docs] = await Promise.all([may('PRESCRIPTIONS'), may('LAB'), may('DOCUMENTS')]);
    const [patient, appointments, prescriptions, labReports, records] = await Promise.all([
      db.patient.findUniqueOrThrow({
        where: { id: patientId },
        select: {
          id: true,
          uniquePatientId: true,
          fullName: true,
          dob: true,
          gender: true,
          bloodGroup: true,
          healthInfo: true,
        },
      }),
      db.appointment.findMany({
        where: { patientId },
        orderBy: { startsAt: 'desc' },
        take: 10,
        select: { id: true, startsAt: true, status: true, reason: true, doctor: { select: { fullName: true } } },
      }),
      rx
        ? db.prescription.findMany({
            where: { patientId, status: 'ISSUED', deletedAt: null },
            orderBy: { createdAt: 'desc' },
            take: 10,
            select: { id: true, createdAt: true, medicines: true },
          })
        : [],
      lab
        ? db.labReport.findMany({
            where: { patientId, deletedAt: null },
            orderBy: { createdAt: 'desc' },
            take: 10,
            select: { id: true, testName: true, createdAt: true },
          })
        : [],
      docs
        ? db.medicalRecord.findMany({
            where: { patientId, deletedAt: null },
            orderBy: { createdAt: 'desc' },
            take: 10,
            select: { id: true, title: true, category: true, createdAt: true },
          })
        : [],
    ]);
    const health = (patient.healthInfo ?? {}) as Record<string, unknown>;
    const list = (v: unknown) =>
      Array.isArray(v)
        ? v.map(String)
        : typeof v === 'string' && v.trim()
          ? v
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean)
          : [];
    const allergies = list(health.allergies);
    const chronicConditions = list(health.chronicConditions);
    const currentMedications = list(health.currentMedications);
    const flags: Array<{ level: 'critical' | 'warning' | 'info'; label: string }> = [];
    if (allergies.length) flags.push({ level: 'critical', label: `Allergies: ${allergies.join(', ')}` });
    if (chronicConditions.length)
      flags.push({ level: 'warning', label: `Chronic conditions: ${chronicConditions.join(', ')}` });
    if (currentMedications.length)
      flags.push({ level: 'info', label: `Currently taking: ${currentMedications.join(', ')}` });
    const noShows = appointments.filter((a) => a.status === 'no_show').length;
    if (noShows >= 2) flags.push({ level: 'info', label: `${noShows} missed appointments` });
    return {
      patient: {
        id: patient.id,
        uniquePatientId: patient.uniquePatientId,
        fullName: patient.fullName,
        gender: patient.gender,
        bloodGroup: patient.bloodGroup,
        dob: patient.dob ? patient.dob.toISOString().slice(0, 10) : null,
      },
      flags,
      allergies,
      chronicConditions,
      currentMedications,
      recentAppointments: {
        shown: true,
        items: appointments.map((a) => ({
          id: a.id,
          startsAt: a.startsAt,
          status: a.status,
          reason: a.reason,
          doctor: a.doctor?.fullName ?? null,
        })),
      },
      recentPrescriptions: { shown: rx, items: prescriptions },
      recentLabReports: { shown: lab, items: labReports },
      vaultRecords: { shown: docs, items: records },
    };
  },
});
