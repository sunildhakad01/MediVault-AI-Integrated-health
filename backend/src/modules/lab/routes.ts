// /api/v1/lab — lab orders and reports.
// • Orders: doctors only (lab.order), LAB consent for the patient, idempotent;
//   tenant from the appointment or the active hospital. Each test is either an
//   entry of the hospital's own catalogue (snapshotted) or a clinician-typed name.
// • Status moves forward one step at a time (ordered → sample_collected →
//   processing → completed) by lab staff; report_uploaded is set only when a
//   report is attached. Transitions are compare-and-set (no lost updates).
// • The hospital-wide order list shows only patients whose consent (or an active
//   break-glass) covers LAB for the actor; doctors see the orders they placed.
// • Report files go to the encrypted file store (platform/files): attaching one moves
//   the order completed → report_uploaded (compare-and-set: one report per order);
//   downloads are access-audited as DOWNLOAD.
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { guardedRouter } from '../../platform/http/policy.ts';
import { cursorArgs, DateOnly, Id, Iso, page, route } from '../../platform/http/route.ts';
import { badRequest, conflict, notFound } from '../../platform/http/errors.ts';
import { MAX_UPLOAD_BYTES, sendFile, storeUpload } from '../../platform/files/store.ts';
import { consentedPatientIds, type ActorContext } from '../../platform/authz/engine.ts';

export const labRouter = guardedRouter('backend/src/modules/lab/routes.ts');

const STATUSES = ['ordered', 'sample_collected', 'processing', 'completed', 'report_uploaded'] as const;
const NEXT: Record<string, string> = {
  ordered: 'sample_collected',
  sample_collected: 'processing',
  processing: 'completed',
};

const Test = z.object({ labTestId: z.string().nullable(), code: z.string().nullable(), name: z.string() });
const Order = z.object({
  id: z.string(),
  patient: z.object({ id: z.string(), uniquePatientId: z.string(), fullName: z.string() }),
  doctor: z.object({ id: z.string(), fullName: z.string() }).nullable(),
  hospitalId: z.string(),
  appointmentId: z.string().nullable(),
  tests: z.array(Test),
  urgency: z.enum(['routine', 'urgent', 'stat']),
  clinicalNotes: z.string().nullable(),
  fastingRequired: z.boolean(),
  status: z.enum(STATUSES),
  createdAt: Iso,
  version: z.number().int(),
});
const orderSelect = {
  id: true,
  patient: { select: { id: true, uniquePatientId: true, fullName: true } },
  doctor: { select: { id: true, fullName: true } },
  hospitalId: true,
  appointmentId: true,
  tests: true,
  urgency: true,
  clinicalNotes: true,
  fastingRequired: true,
  status: true,
  createdAt: true,
  version: true,
} as const satisfies Prisma.LabOrderSelect;
type OrderRow = Prisma.LabOrderGetPayload<{ select: typeof orderSelect }>;
/** Legacy orders stored tests as plain strings. */
const orderView = (o: OrderRow) => ({
  ...o,
  tests: (Array.isArray(o.tests) ? o.tests : []).map((t) =>
    typeof t === 'string'
      ? { labTestId: null, code: null, name: t }
      : { labTestId: null, code: null, name: '', ...(t as Record<string, unknown>) },
  ) as Array<z.infer<typeof Test>>,
});

const Report = z.object({
  id: z.string(),
  labOrderId: z.string().nullable(),
  patientId: z.string(),
  hospitalId: z.string(),
  testName: z.string().nullable(),
  reportDate: z.string().nullable(),
  hasFile: z.boolean(),
  /** Uploaded before the encrypted store: the original is being migrated. */
  legacyDocumentUnavailable: z.boolean(),
  createdAt: Iso,
});
const reportSelect = {
  id: true,
  labOrderId: true,
  patientId: true,
  hospitalId: true,
  testName: true,
  reportDate: true,
  legacyDocumentUnavailable: true,
  createdAt: true,
  document: { select: { id: true } },
} as const satisfies Prisma.LabReportSelect;
const reportView = ({ reportDate, document, ...r }: Prisma.LabReportGetPayload<{ select: typeof reportSelect }>) => ({
  ...r,
  reportDate: reportDate ? reportDate.toISOString().slice(0, 10) : null,
  hasFile: !!document,
});

// ── orders ───────────────────────────────────────────────────────────────────

route(labRouter, {
  method: 'POST',
  path: '/orders',
  summary: 'Order lab tests for a patient (doctors; LAB consent)',
  action: 'lab.order',
  resource: ['patient', 'body.patientId'],
  idempotent: true,
  body: z.strictObject({
    patientId: Id.describe('Patient id or MediVault id (MV-…)'),
    appointmentId: Id.optional(),
    tests: z
      .array(z.union([z.strictObject({ labTestId: Id }), z.strictObject({ name: z.string().trim().min(2).max(200) })]))
      .min(1)
      .max(50),
    urgency: z.enum(['routine', 'urgent', 'stat']).default('routine'),
    clinicalNotes: z.string().trim().max(4000).optional(),
    fastingRequired: z.boolean().default(false),
  }),
  response: Order,
  handler: async ({ db, actor, resource, body }) => {
    const patientId = resource?.patientId as string;
    let hospitalId = actor?.activeHospitalId ?? null;
    if (body.appointmentId) {
      const appt = await db.appointment.findUnique({
        where: { id: body.appointmentId },
        select: { doctorId: true, patientId: true, hospitalId: true },
      });
      if (!appt || appt.doctorId !== actor?.doctorId || appt.patientId !== patientId)
        throw notFound('Appointment for this doctor and patient');
      hospitalId = appt.hospitalId;
    }
    if (!hospitalId) throw conflict('HOSPITAL_NOT_SELECTED', 'Select your hospital first');

    const ids = body.tests.flatMap((t) => ('labTestId' in t ? [t.labTestId] : []));
    const catalogue = ids.length
      ? await db.labTest.findMany({
          where: { id: { in: ids }, hospitalId, active: true },
          select: { id: true, code: true, name: true },
        })
      : [];
    const tests = body.tests.map((t) => {
      if (!('labTestId' in t)) return { labTestId: null, code: null, name: t.name };
      const c = catalogue.find((x) => x.id === t.labTestId);
      if (!c) throw badRequest('A selected test is not in this hospital’s active catalogue');
      return { labTestId: c.id, code: c.code, name: c.name };
    });

    const created = await db.labOrder
      .create({
        data: {
          id: `LAB-${randomUUID().slice(0, 8).toUpperCase()}`,
          patientId,
          appointmentId: body.appointmentId ?? null,
          doctorId: actor?.doctorId ?? null,
          hospitalId,
          tests,
          urgency: body.urgency,
          clinicalNotes: body.clinicalNotes || null,
          fastingRequired: body.fastingRequired,
        },
        select: orderSelect,
      })
      .catch((err: unknown) => {
        if ((err as { code?: string }).code === 'P2002')
          throw conflict('ALREADY_ORDERED', 'This appointment already has a lab order');
        throw err;
      });
    return orderView(created);
  },
});

route(labRouter, {
  method: 'GET',
  path: '/orders',
  summary: 'Lab orders of the active hospital — only patients whose consent (or break-glass) covers LAB for you',
  action: 'lab.read',
  resource: 'tenant',
  paginated: true,
  query: z.strictObject({ status: z.enum(STATUSES).optional(), withoutReport: z.enum(['true', 'false']).optional() }),
  response: z.array(Order),
  handler: async ({ db, actor, query, page: p }) => {
    const where: Prisma.LabOrderWhereInput = {
      hospitalId: actor?.activeHospitalId as string,
      deletedAt: null,
      ...(actor?.role === 'doctor' && { doctorId: actor.doctorId ?? '__none__' }),
      ...(query.status && { status: query.status }),
      ...(query.withoutReport === 'true' && { labReports: { none: {} } }),
    };
    // Per-row consent (the carried Phase 4 item): the list never shows a patient the
    // actor could not open individually.
    const candidates = await db.labOrder.findMany({
      where,
      select: { patientId: true },
      distinct: ['patientId'],
      take: 5000,
    });
    const allowed = await consentedPatientIds(
      db,
      actor as ActorContext,
      'LAB',
      candidates.map((c) => c.patientId),
    );
    const rows = await db.labOrder.findMany({
      where: { ...where, patientId: { in: [...allowed] } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: orderSelect,
      ...cursorArgs(p),
    });
    return page(rows.map(orderView), p.take);
  },
});

route(labRouter, {
  method: 'GET',
  path: '/orders/patient/:patientId',
  summary: 'A patient’s lab orders (LAB consent, break-glass, or the patient)',
  action: 'lab.read',
  resource: ['patient', 'params.patientId'],
  params: z.strictObject({ patientId: Id }),
  paginated: true,
  response: z.array(Order),
  handler: async ({ db, resource, page: p }) => {
    const rows = await db.labOrder.findMany({
      where: { patientId: resource?.patientId as string, deletedAt: null },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: orderSelect,
      ...cursorArgs(p),
    });
    return page(rows.map(orderView), p.take);
  },
});

route(labRouter, {
  method: 'POST',
  path: '/orders/:id/advance',
  summary: 'Move an order to its next status (lab staff); fails if someone else moved it first',
  action: 'lab.result',
  resource: ['lab_order', 'params.id'],
  params: z.strictObject({ id: Id }),
  body: z.strictObject({ from: z.enum(['ordered', 'sample_collected', 'processing']) }),
  status: 200,
  response: Order,
  handler: async ({ db, params, body }) => {
    const to = NEXT[body.from] as (typeof STATUSES)[number];
    const { count } = await db.labOrder.updateMany({
      where: { id: params.id, status: body.from, deletedAt: null },
      data: { status: to, version: { increment: 1 } },
    });
    if (!count) {
      const current = await db.labOrder.findUnique({ where: { id: params.id }, select: { status: true } });
      if (!current) throw notFound('Lab order');
      throw conflict('STATUS_CHANGED', `The order is already ${current.status}`);
    }
    return orderView(await db.labOrder.findUniqueOrThrow({ where: { id: params.id }, select: orderSelect }));
  },
});

// ── reports ──────────────────────────────────────────────────────────────────

route(labRouter, {
  method: 'POST',
  path: '/orders/:id/report',
  summary: 'Attach the report file (PDF or image) to a completed order (lab staff; virus-scanned, encrypted)',
  action: 'lab.result',
  // The order id is in the path: a multipart body is parsed only after the policy runs.
  resource: ['lab_order', 'params.id'],
  params: z.strictObject({ id: Id }),
  upload: { field: 'file', maxBytes: MAX_UPLOAD_BYTES },
  rateLimit: 'upload',
  body: z.strictObject({ testName: z.string().trim().min(2).max(300), reportDate: DateOnly.optional() }),
  response: Report,
  handler: async ({ db, actor, params, body, file }) => {
    if (!file) throw badRequest('Attach the report as the "file" field');
    // Claim the order first: a second upload (or a race) gets 409 and stores nothing.
    const { count } = await db.labOrder.updateMany({
      where: { id: params.id, status: 'completed', deletedAt: null },
      data: { status: 'report_uploaded', version: { increment: 1 } },
    });
    const order = await db.labOrder.findUnique({
      where: { id: params.id },
      select: { status: true, patientId: true, hospitalId: true },
    });
    if (!order) throw notFound('Lab order');
    if (!count) {
      throw conflict(
        'STATUS_CHANGED',
        order.status === 'report_uploaded'
          ? 'A report is already attached'
          : `The order is ${order.status}, not completed`,
      );
    }
    const stored = await storeUpload(db, {
      data: file.buffer,
      filename: file.originalname,
      patientId: order.patientId,
      hospitalId: order.hospitalId,
      createdBy: actor?.userId as string,
      accept: 'document',
    });
    const report = await db.labReport.create({
      data: {
        labOrderId: params.id,
        patientId: order.patientId,
        hospitalId: order.hospitalId,
        uploadedBy: actor?.userId as string,
        testName: body.testName,
        ...(body.reportDate && { reportDate: new Date(`${body.reportDate}T00:00:00Z`) }),
      },
      select: { id: true },
    });
    await db.clinicalDocument.create({
      data: {
        patientId: order.patientId,
        hospitalId: order.hospitalId,
        fileId: stored.file.id,
        source: 'LAB_REPORT',
        category: 'report',
        title: body.testName,
        labReportId: report.id,
        ...(body.reportDate && { documentDate: new Date(`${body.reportDate}T00:00:00Z`) }),
        createdBy: actor?.userId as string,
      },
    });
    return reportView(await db.labReport.findUniqueOrThrow({ where: { id: report.id }, select: reportSelect }));
  },
});

route(labRouter, {
  method: 'GET',
  path: '/reports/:id/file',
  summary: 'Download a lab report file (decrypted; access-audited as DOWNLOAD)',
  action: 'lab.read',
  resource: ['lab_report', 'params.id'],
  params: z.strictObject({ id: Id }),
  audit: 'DOWNLOAD',
  raw: true,
  response: z.unknown(),
  handler: async ({ db, res, params }) => {
    const doc = await db.clinicalDocument.findFirst({
      where: { labReportId: params.id, deletedAt: null },
      select: { fileId: true },
    });
    if (!doc) throw notFound('Report file');
    await sendFile(res, db, doc.fileId);
  },
});

route(labRouter, {
  method: 'GET',
  path: '/reports/patient/:patientId',
  summary: 'A patient’s lab reports (LAB consent, break-glass, or the patient)',
  action: 'lab.read',
  resource: ['patient', 'params.patientId'],
  params: z.strictObject({ patientId: Id }),
  paginated: true,
  response: z.array(Report),
  handler: async ({ db, resource, page: p }) => {
    const rows = await db.labReport.findMany({
      where: { patientId: resource?.patientId as string, deletedAt: null },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: reportSelect,
      ...cursorArgs(p),
    });
    return page(rows.map(reportView), p.take);
  },
});

route(labRouter, {
  method: 'GET',
  path: '/reports/:id',
  summary: 'One lab report',
  action: 'lab.read',
  resource: ['lab_report', 'params.id'],
  params: z.strictObject({ id: Id }),
  response: Report,
  handler: async ({ db, params }) => {
    const row = await db.labReport.findFirst({ where: { id: params.id, deletedAt: null }, select: reportSelect });
    if (!row) throw notFound('Lab report');
    return reportView(row);
  },
});
