// /api/v1/beds — wards, beds and admissions of the active hospital (B-31).
// Admit and discharge lock the bed row (SELECT … FOR UPDATE) inside the request
// transaction, write the admission history (bed_admissions, one open admission
// per bed and per patient by partial unique index) and only then flip the bed.
// A bed's status can never be set to or from "occupied" by hand.
import { z } from 'zod';
import type { BedStatus, Prisma } from '@prisma/client';
import { guardedRouter } from '../../platform/http/policy.ts';
import { cursorArgs, DateOnly, Id, Iso, IsoOpt, page, route } from '../../platform/http/route.ts';
import { badRequest, conflict, notFound } from '../../platform/http/errors.ts';

export const bedsRouter = guardedRouter('backend/src/modules/beds/routes.ts');

export const WARD_TYPES = ['general', 'icu', 'semi_private', 'private', 'emergency'] as const;
const ADMISSION_TYPES = ['elective', 'emergency', 'day_care', 'transfer'] as const;
const DISCHARGE_CONDITIONS = ['stable', 'improved', 'referred', 'deceased'] as const;
const MANUAL_STATUSES = ['available', 'maintenance', 'reserved'] as const;

const tenantOf = (actor: { activeHospitalId: string | null } | null) => actor?.activeHospitalId as string;

const Ward = z.object({
  id: z.string(),
  name: z.string(),
  type: z.string(),
  totalBeds: z.number().int(),
  counts: z.object({
    available: z.number().int(),
    occupied: z.number().int(),
    maintenance: z.number().int(),
    reserved: z.number().int(),
  }),
});

const Bed = z.object({
  id: z.string(),
  wardId: z.string(),
  bedNumber: z.string(),
  status: z.enum(['available', 'occupied', 'maintenance', 'reserved']),
  admission: z
    .object({
      id: z.string(),
      admittedAt: Iso,
      admissionType: z.string(),
      admittingDoctorId: z.string().nullable(),
      patient: z.object({ id: z.string(), uniquePatientId: z.string(), fullName: z.string() }),
    })
    .nullable(),
  version: z.number().int(),
});

const bedSelect = {
  id: true,
  wardId: true,
  bedNumber: true,
  status: true,
  version: true,
  bedAdmissions: {
    where: { dischargedAt: null },
    take: 1,
    select: {
      id: true,
      admittedAt: true,
      admissionType: true,
      admittingDoctorId: true,
      patient: { select: { id: true, uniquePatientId: true, fullName: true } },
    },
  },
} as const satisfies Prisma.BedSelect;

type BedRow = Prisma.BedGetPayload<{ select: typeof bedSelect }>;
const bedView = ({ bedAdmissions, ...b }: BedRow) => ({ ...b, admission: bedAdmissions[0] ?? null });

/** Locks the bed row for the rest of the request transaction. */
async function lockBed(db: Prisma.TransactionClient, bedId: string, hospitalId: string) {
  const rows = await db.$queryRaw<Array<{ id: string; status: BedStatus }>>`
    SELECT id, status FROM beds WHERE id = ${bedId} AND "hospitalId" = ${hospitalId} AND "deletedAt" IS NULL FOR UPDATE`;
  const bed = rows[0];
  if (!bed) throw notFound('Bed');
  return bed;
}

// ── Wards ────────────────────────────────────────────────────────────────────

route(bedsRouter, {
  method: 'GET',
  path: '/wards',
  summary: 'Wards of the active hospital with bed counts by status',
  action: 'beds.read',
  resource: 'tenant',
  paginated: true,
  response: z.array(Ward),
  handler: async ({ db, actor, page: p }) => {
    const hospitalId = tenantOf(actor);
    const wards = await db.ward.findMany({
      where: { hospitalId, deletedAt: null },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      select: { id: true, name: true, type: true, totalBeds: true },
      ...cursorArgs(p),
    });
    const counts = await db.bed.groupBy({
      by: ['wardId', 'status'],
      where: { hospitalId, deletedAt: null, wardId: { in: wards.map((w) => w.id) } },
      _count: { _all: true },
    });
    const view = wards.map((w) => {
      const c = { available: 0, occupied: 0, maintenance: 0, reserved: 0 };
      for (const row of counts) if (row.wardId === w.id) c[row.status] = row._count._all;
      return { ...w, counts: c };
    });
    return page(view, p.take);
  },
});

route(bedsRouter, {
  method: 'POST',
  path: '/wards',
  summary: 'Create a ward and its numbered beds',
  action: 'beds.write',
  resource: 'tenant',
  idempotent: true,
  body: z.strictObject({
    name: z.string().trim().min(2).max(100),
    type: z.enum(WARD_TYPES),
    totalBeds: z.number().int().min(1).max(500),
    bedPrefix: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z0-9]{1,6}$/)
      .optional(),
  }),
  response: Ward,
  handler: async ({ db, actor, body }) => {
    const hospitalId = tenantOf(actor);
    const exists = await db.ward.findFirst({
      where: { hospitalId, deletedAt: null, name: { equals: body.name, mode: 'insensitive' } },
    });
    if (exists) throw conflict('ALREADY_EXISTS', 'A ward with this name already exists');
    const ward = await db.ward.create({
      data: { hospitalId, name: body.name, type: body.type, totalBeds: body.totalBeds },
      select: { id: true, name: true, type: true, totalBeds: true },
    });
    const prefix =
      body.bedPrefix ??
      (body.name
        .replace(/[^A-Za-z0-9]/g, '')
        .slice(0, 3)
        .toUpperCase() ||
        'BED');
    await db.bed.createMany({
      data: Array.from({ length: body.totalBeds }, (_, i) => ({
        wardId: ward.id,
        hospitalId,
        bedNumber: `${prefix}-${String(i + 1).padStart(3, '0')}`,
      })),
    });
    return { ...ward, counts: { available: body.totalBeds, occupied: 0, maintenance: 0, reserved: 0 } };
  },
});

// ── Beds ─────────────────────────────────────────────────────────────────────

route(bedsRouter, {
  method: 'GET',
  path: '/',
  summary: 'Beds of the active hospital (filter by ward / status)',
  action: 'beds.read',
  resource: 'tenant',
  paginated: true,
  query: z.strictObject({
    wardId: Id.optional(),
    status: z.enum(['available', 'occupied', 'maintenance', 'reserved']).optional(),
  }),
  response: z.array(Bed),
  handler: async ({ db, actor, query, page: p }) => {
    const rows = await db.bed.findMany({
      where: {
        hospitalId: tenantOf(actor),
        deletedAt: null,
        ...(query.wardId && { wardId: query.wardId }),
        ...(query.status && { status: query.status }),
      },
      orderBy: [{ bedNumber: 'asc' }, { id: 'asc' }],
      select: bedSelect,
      ...cursorArgs(p),
    });
    return page(rows.map(bedView), p.take);
  },
});

route(bedsRouter, {
  method: 'POST',
  path: '/:bedId/admit',
  summary: 'Admit a registered patient to an available bed',
  action: 'beds.write',
  resource: ['bed', 'params.bedId'],
  idempotent: true,
  params: z.strictObject({ bedId: Id }),
  body: z.strictObject({
    patientId: Id.describe('Patient id or MediVault patient id (MV-…)'),
    admittingDoctorId: Id.nullable().optional(),
    admissionType: z.enum(ADMISSION_TYPES).default('elective'),
    reason: z.string().trim().min(3).max(2000),
  }),
  status: 200,
  response: Bed,
  handler: async ({ db, actor, params, body }) => {
    const hospitalId = tenantOf(actor);
    const bed = await lockBed(db, params.bedId, hospitalId);
    if (bed.status !== 'available') throw conflict('BED_NOT_AVAILABLE', `This bed is ${bed.status}`);

    const patient = await db.patient.findFirst({
      where: { OR: [{ id: body.patientId }, { uniquePatientId: body.patientId }], deletedAt: null },
      select: { id: true },
    });
    if (!patient) throw notFound('Patient (register the patient first)');
    if (body.admittingDoctorId) {
      const doc = await db.doctor.findFirst({
        where: { id: body.admittingDoctorId, hospitalId },
        select: { id: true },
      });
      if (!doc) throw badRequest('The admitting doctor must belong to this hospital');
    }
    const open = await db.bedAdmission.findFirst({
      where: { patientId: patient.id, dischargedAt: null },
      select: { id: true },
    });
    if (open) throw conflict('PATIENT_ALREADY_ADMITTED', 'This patient already has an open admission');

    const admittedAt = new Date();
    // A concurrent admission of the same patient elsewhere loses on the partial unique index.
    await db.bedAdmission
      .create({
        data: {
          hospitalId,
          bedId: bed.id,
          patientId: patient.id,
          admittingDoctorId: body.admittingDoctorId ?? null,
          admittedBy: actor?.userId as string,
          admittedAt,
          admissionType: body.admissionType,
          admissionReason: body.reason,
        },
      })
      .catch((err: unknown) => {
        if ((err as { code?: string }).code === 'P2002')
          throw conflict('PATIENT_ALREADY_ADMITTED', 'This patient already has an open admission');
        throw err;
      });
    const updated = await db.bed.update({
      where: { id: bed.id },
      data: {
        status: 'occupied',
        patientId: patient.id,
        admittedAt,
        admittingDoctorId: body.admittingDoctorId ?? null,
        dischargedAt: null,
        dischargeNotes: null,
        version: { increment: 1 },
      },
      select: bedSelect,
    });
    return bedView(updated);
  },
});

route(bedsRouter, {
  method: 'POST',
  path: '/:bedId/discharge',
  summary: 'Discharge the patient in an occupied bed',
  action: 'beds.write',
  resource: ['bed', 'params.bedId'],
  idempotent: true,
  params: z.strictObject({ bedId: Id }),
  body: z.strictObject({
    summary: z.string().trim().min(3).max(3500),
    condition: z.enum(DISCHARGE_CONDITIONS),
    followUpDate: DateOnly.nullable().optional(),
  }),
  status: 200,
  response: Bed.extend({ discharged: z.object({ admissionId: z.string(), dischargedAt: Iso, admittedAt: IsoOpt }) }),
  handler: async ({ db, actor, params, body }) => {
    const hospitalId = tenantOf(actor);
    const bed = await lockBed(db, params.bedId, hospitalId);
    const admission = await db.bedAdmission.findFirst({
      where: { bedId: bed.id, dischargedAt: null },
      select: { id: true, admittedAt: true },
    });
    if (bed.status !== 'occupied' || !admission)
      throw conflict('BED_NOT_OCCUPIED', 'There is no admitted patient in this bed');

    const dischargedAt = new Date();
    const notes = [
      `Condition at discharge: ${body.condition}`,
      body.followUpDate ? `Follow-up: ${body.followUpDate}` : null,
      '',
      body.summary,
    ]
      .filter((x) => x !== null)
      .join('\n');
    await db.bedAdmission.update({
      where: { id: admission.id },
      data: { dischargedAt, dischargedBy: actor?.userId as string, dischargeNotes: notes, version: { increment: 1 } },
    });
    const updated = await db.bed.update({
      where: { id: bed.id },
      data: {
        status: 'available',
        patientId: null,
        admittingDoctorId: null,
        dischargedAt,
        dischargeNotes: null,
        version: { increment: 1 },
      },
      select: bedSelect,
    });
    return {
      ...bedView(updated),
      discharged: { admissionId: admission.id, dischargedAt, admittedAt: admission.admittedAt },
    };
  },
});

route(bedsRouter, {
  method: 'PUT',
  path: '/:bedId/status',
  summary: 'Mark an unoccupied bed available, under maintenance or reserved',
  action: 'beds.write',
  resource: ['bed', 'params.bedId'],
  params: z.strictObject({ bedId: Id }),
  body: z.strictObject({ status: z.enum(MANUAL_STATUSES) }),
  response: Bed,
  handler: async ({ db, actor, params, body }) => {
    const bed = await lockBed(db, params.bedId, tenantOf(actor));
    if (bed.status === 'occupied') throw conflict('BED_OCCUPIED', 'Discharge the patient before changing this bed');
    const updated = await db.bed.update({
      where: { id: bed.id },
      data: { status: body.status, version: { increment: 1 } },
      select: bedSelect,
    });
    return bedView(updated);
  },
});
