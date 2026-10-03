// /api/v1/invoices and /api/v1/payments — billing (B-04, F-BE-1).
// • Invoices belong to the active hospital; amounts are integer paise computed
//   on the server from the line items; numbers come from mv_next_invoice_number.
// • Offline payments (cash/UPI/card/net banking/insurance) are recorded by billing
//   staff or the hospital admin only, need a reconcilable reference and always
//   settle the stored total.
// • Gateway payments: the patient pays their own invoice. The signature is always
//   verified; PAYMENTS_MODE=mock (refused in production) signs test payments with
//   a server-derived key and the UI labels them TEST PAYMENT. Webhooks are signed,
//   idempotent and applied by mv_payment_webhook (no session, no tenant).
// • A paid invoice is never reset; side effects go through the outbox.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { guardedRouter } from '../../platform/http/policy.ts';
import { cursorArgs, Id, Iso, IsoOpt, page, route } from '../../platform/http/route.ts';
import { AppError, badRequest, conflict, notFound } from '../../platform/http/errors.ts';
import { formatInr, gstPaise } from '../../platform/money/paise.ts';
import { derivedKey } from '../../platform/crypto/secretbox.ts';
import { callProvider } from '../../platform/outbound/breaker.ts';
import { notifyUser } from '../../platform/outbox/outbox.ts';

export const invoicesRouter = guardedRouter('backend/src/modules/billing/routes.ts#invoices');
export const paymentsRouter = guardedRouter('backend/src/modules/billing/routes.ts#payments');

// ── views ────────────────────────────────────────────────────────────────────

const LineItem = z.object({
  service: z.string(),
  qty: z.number().int(),
  unitPricePaise: z.number().int().optional(),
  amountPaise: z.number().int(),
});
const Invoice = z.object({
  id: z.string(),
  invoiceNumber: z.string(),
  financialYear: z.string(),
  status: z.enum(['draft', 'sent', 'paid', 'cancelled', 'refunded']),
  patient: z.object({ id: z.string(), uniquePatientId: z.string(), fullName: z.string() }),
  doctorId: z.string().nullable(),
  appointmentId: z.string().nullable(),
  lineItems: z.array(LineItem),
  subtotalPaise: z.number().int(),
  gstRateBp: z.number().int(),
  gstAmountPaise: z.number().int(),
  totalPaise: z.number().int(),
  currency: z.string(),
  gstin: z.string().nullable(),
  paidAt: IsoOpt,
  paymentMethod: z.string().nullable(),
  paymentReference: z.string().nullable(),
  createdAt: Iso,
  version: z.number().int(),
});
const invoiceSelect = {
  id: true,
  invoiceNumber: true,
  financialYear: true,
  status: true,
  patient: { select: { id: true, uniquePatientId: true, fullName: true } },
  doctorId: true,
  appointmentId: true,
  lineItems: true,
  subtotalPaise: true,
  gstRateBp: true,
  gstAmountPaise: true,
  totalPaise: true,
  currency: true,
  gstin: true,
  paidAt: true,
  paymentMethod: true,
  paymentReference: true,
  createdAt: true,
  version: true,
} as const satisfies Prisma.InvoiceSelect;
type InvoiceRow = Prisma.InvoiceGetPayload<{ select: typeof invoiceSelect }>;
const invoiceView = (r: InvoiceRow) => ({
  ...r,
  lineItems: (Array.isArray(r.lineItems) ? r.lineItems : []) as Array<z.infer<typeof LineItem>>,
});

/** Locks the invoice row for the rest of the request transaction. */
async function lockInvoice(db: Prisma.TransactionClient, id: string) {
  const rows = await db.$queryRaw<
    Array<{ id: string; status: string; totalPaise: number; patientId: string; hospitalId: string }>
  >`
    SELECT id, status::text AS status, "totalPaise", "patientId", "hospitalId" FROM invoices
    WHERE id = ${id} AND "deletedAt" IS NULL FOR UPDATE`;
  const inv = rows[0];
  if (!inv) throw notFound('Invoice');
  return inv;
}

function payable(status: string) {
  if (status === 'paid') throw conflict('ALREADY_PAID', 'This invoice is already paid');
  if (status !== 'sent') throw conflict('NOT_PAYABLE', `A ${status} invoice cannot be paid`);
}

async function notifyPatientOf(
  db: Prisma.TransactionClient,
  patientId: string,
  hospitalId: string,
  title: string,
  message: string,
  email?: string,
) {
  const p = await db.patient.findUnique({ where: { id: patientId }, select: { userId: true } });
  if (!p?.userId) return;
  await notifyUser(
    db,
    { userId: p.userId, type: 'payment', title, message, ...(email && { email: { subject: email } }) },
    hospitalId,
  );
}

// ── invoices ─────────────────────────────────────────────────────────────────

route(invoicesRouter, {
  method: 'POST',
  path: '/',
  summary: 'Create an invoice at the active hospital (totals computed on the server, in paise)',
  action: 'billing.write',
  resource: 'tenant',
  idempotent: true,
  body: z.strictObject({
    patientId: Id.describe('Patient id or MediVault id (MV-…)'),
    doctorId: Id.nullable().optional(),
    appointmentId: Id.nullable().optional(),
    lineItems: z
      .array(
        z.strictObject({
          service: z.string().trim().min(1).max(200),
          qty: z.number().int().min(1).max(1000).default(1),
          unitPricePaise: z.number().int().min(0).max(100_000_000),
        }),
      )
      .min(1)
      .max(200),
    gstRateBp: z.number().int().min(0).max(2800).default(1800),
  }),
  response: Invoice,
  handler: async ({ db, actor, body }) => {
    const hospitalId = actor?.activeHospitalId as string;
    const patient = await db.patient.findFirst({
      where: { OR: [{ id: body.patientId }, { uniquePatientId: body.patientId }], deletedAt: null },
      select: { id: true },
    });
    if (!patient) throw notFound('Patient');
    if (body.doctorId) {
      const d = await db.doctor.findFirst({ where: { id: body.doctorId, hospitalId }, select: { id: true } });
      if (!d) throw badRequest('The doctor must belong to this hospital');
    }
    if (body.appointmentId) {
      const a = await db.appointment.findUnique({
        where: { id: body.appointmentId },
        select: { patientId: true, hospitalId: true },
      });
      if (!a || a.hospitalId !== hospitalId || a.patientId !== patient.id)
        throw badRequest('The appointment must be this patient’s, at this hospital');
    }
    const items = body.lineItems.map((i) => ({ ...i, amountPaise: i.qty * i.unitPricePaise }));
    const subtotalPaise = items.reduce((s, i) => s + i.amountPaise, 0);
    if (!Number.isSafeInteger(subtotalPaise) || subtotalPaise > 1_000_000_000)
      throw badRequest('The invoice total is too large');
    const gstAmountPaise = gstPaise(subtotalPaise, body.gstRateBp);

    const [num] = await db.$queryRaw<Array<{ invoiceNumber: string; financialYear: string }>>`
      SELECT mv_next_invoice_number(${hospitalId}, now()) AS "invoiceNumber",
             mv_financial_year(now(), (SELECT "timeZone" FROM hospitals WHERE id = ${hospitalId})) AS "financialYear"`;
    const hospital = await db.hospital.findUnique({ where: { id: hospitalId }, select: { gstin: true } });
    const created = await db.invoice
      .create({
        data: {
          patientId: patient.id,
          doctorId: body.doctorId ?? null,
          hospitalId,
          appointmentId: body.appointmentId ?? null,
          invoiceNumber: num?.invoiceNumber as string,
          financialYear: num?.financialYear as string,
          lineItems: items,
          subtotalPaise,
          gstRateBp: body.gstRateBp,
          gstAmountPaise,
          totalPaise: subtotalPaise + gstAmountPaise,
          currency: 'INR',
          status: 'sent',
          gstin: hospital?.gstin ?? null,
        },
        select: invoiceSelect,
      })
      .catch((err: unknown) => {
        if ((err as { code?: string }).code === 'P2002')
          throw conflict('APPOINTMENT_ALREADY_INVOICED', 'This appointment already has an invoice');
        throw err;
      });
    await notifyPatientOf(
      db,
      patient.id,
      hospitalId,
      'Invoice ready',
      `Invoice ${created.invoiceNumber} for ${formatInr(created.totalPaise)} is ready for payment.`,
    );
    return invoiceView(created);
  },
});

route(invoicesRouter, {
  method: 'GET',
  path: '/',
  summary: 'Invoices of the active hospital',
  action: 'billing.read',
  resource: 'tenant',
  paginated: true,
  query: z.strictObject({
    status: z.enum(['draft', 'sent', 'paid', 'cancelled', 'refunded']).optional(),
    patientId: Id.optional(),
  }),
  response: z.array(Invoice),
  handler: async ({ db, actor, query, page: p }) => {
    const rows = await db.invoice.findMany({
      where: {
        hospitalId: actor?.activeHospitalId as string,
        deletedAt: null,
        ...(query.status && { status: query.status }),
        ...(query.patientId && { patient: { OR: [{ id: query.patientId }, { uniquePatientId: query.patientId }] } }),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: invoiceSelect,
      ...cursorArgs(p),
    });
    return page(rows.map(invoiceView), p.take);
  },
});

route(invoicesRouter, {
  method: 'GET',
  path: '/mine',
  summary: 'The signed-in patient’s invoices',
  action: 'self.read',
  resource: 'self',
  paginated: true,
  response: z.array(Invoice.extend({ hospitalName: z.string() })),
  handler: async ({ db, actor, page: p }) => {
    const rows = await db.invoice.findMany({
      where: { patientId: actor?.patientId as string, deletedAt: null, status: { not: 'draft' } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { ...invoiceSelect, hospital: { select: { name: true } } },
      ...cursorArgs(p),
    });
    return page(
      rows.map(({ hospital, ...r }) => ({ ...invoiceView(r), hospitalName: hospital.name })),
      p.take,
    );
  },
});

route(invoicesRouter, {
  method: 'GET',
  path: '/:id',
  summary: 'One invoice',
  action: 'billing.read',
  resource: ['invoice', 'params.id'],
  params: z.strictObject({ id: Id }),
  response: Invoice,
  handler: async ({ db, params }) => {
    const row = await db.invoice.findFirst({ where: { id: params.id, deletedAt: null }, select: invoiceSelect });
    if (!row) throw notFound('Invoice');
    return invoiceView(row);
  },
});

const REFERENCE_RULES: Record<string, RegExp> = {
  cash: /^[A-Za-z0-9/_-]{3,40}$/, // receipt-book number
  upi: /^[0-9]{12}$/, // UPI transaction reference (UTR / RRN, 12 digits)
  card: /^[A-Za-z0-9]{6,40}$/, // terminal approval / RRN
  netbanking: /^[A-Za-z0-9]{6,40}$/,
  insurance: /^[A-Za-z0-9/_-]{3,64}$/, // claim / settlement reference
};

route(invoicesRouter, {
  method: 'POST',
  path: '/:id/payments',
  summary: 'Record an offline payment of the full amount (billing staff / hospital admin)',
  action: 'billing.collect',
  resource: ['invoice', 'params.id'],
  idempotent: true,
  params: z.strictObject({ id: Id }),
  body: z.strictObject({
    method: z.enum(['cash', 'upi', 'card', 'netbanking', 'insurance']),
    reference: z.string().trim().min(3).max(64),
  }),
  response: Invoice,
  handler: async ({ db, actor, params, body }) => {
    const inv = await lockInvoice(db, params.id);
    payable(inv.status);
    if (!REFERENCE_RULES[body.method]?.test(body.reference))
      throw badRequest(
        body.method === 'upi'
          ? 'Enter the 12-digit UPI transaction reference (UTR)'
          : 'Enter a valid reference for this payment',
      );
    const now = new Date();
    await db.invoicePayment.create({
      data: {
        invoiceId: inv.id,
        hospitalId: inv.hospitalId,
        amountPaise: inv.totalPaise,
        method: body.method,
        status: 'captured',
        reference: body.reference,
        recordedBy: actor?.userId as string,
        capturedAt: now,
      },
    });
    const updated = await db.invoice.update({
      where: { id: inv.id },
      data: {
        status: 'paid',
        paidAt: now,
        paymentMethod: body.method,
        paymentReference: body.reference,
        version: { increment: 1 },
      },
      select: invoiceSelect,
    });
    await notifyPatientOf(
      db,
      inv.patientId,
      inv.hospitalId,
      'Payment received',
      `Payment of ${formatInr(inv.totalPaise)} for invoice ${updated.invoiceNumber} was received (ref. ${body.reference}).`,
      'Payment received',
    );
    return invoiceView(updated);
  },
});

// ── gateway payments (the patient pays their own invoice) ────────────────────

type Mode = 'razorpay' | 'mock' | 'off';
export function paymentsMode(): Mode {
  const mode = (process.env.PAYMENTS_MODE ?? 'off') as Mode;
  if (mode === 'mock') return process.env.NODE_ENV === 'production' ? 'off' : 'mock';
  if (mode === 'razorpay') return process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET ? 'razorpay' : 'off';
  return 'off';
}
const signingKey = (mode: Mode) =>
  mode === 'mock' ? derivedKey('payments.mock') : Buffer.from(process.env.RAZORPAY_KEY_SECRET as string);
const sign = (mode: Mode, orderId: string, paymentId: string) =>
  createHmac('sha256', signingKey(mode)).update(`${orderId}|${paymentId}`).digest('hex');
function sameHex(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

async function createGatewayOrder(amountPaise: number, receipt: string): Promise<string> {
  const auth = Buffer.from(`${process.env.RAZORPAY_KEY_ID}:${process.env.RAZORPAY_KEY_SECRET}`).toString('base64');
  return callProvider('razorpay', { timeoutMs: 10_000 }, async (signal) => {
    const res = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount: amountPaise, currency: 'INR', receipt }),
      signal,
    });
    if (!res.ok) throw new AppError(502, 'GATEWAY_ERROR', 'The payment gateway refused the order');
    return ((await res.json()) as { id: string }).id;
  });
}

route(paymentsRouter, {
  method: 'POST',
  path: '/orders',
  summary: 'Start paying an invoice (creates a gateway order for the stored total)',
  action: 'billing.pay',
  resource: ['invoice', 'body.invoiceId'],
  body: z.strictObject({ invoiceId: Id }),
  response: z.object({
    mode: z.enum(['razorpay', 'mock']),
    orderId: z.string(),
    amountPaise: z.number().int(),
    currency: z.literal('INR'),
    keyId: z.string().nullable(),
    /** Only in mock mode: what a test payment needs to complete (clearly not a real payment). */
    test: z.object({ paymentId: z.string(), signature: z.string() }).nullable(),
  }),
  handler: async ({ db, actor, body }) => {
    const mode = paymentsMode();
    if (mode === 'off')
      throw new AppError(503, 'PAYMENTS_UNAVAILABLE', 'Online payment is not available. Please pay at the hospital.');
    const inv = await lockInvoice(db, body.invoiceId);
    payable(inv.status);
    const orderId =
      mode === 'mock'
        ? `order_test_${randomBytes(8).toString('hex')}`
        : await createGatewayOrder(inv.totalPaise, inv.id);
    await db.invoicePayment.create({
      data: {
        invoiceId: inv.id,
        hospitalId: inv.hospitalId,
        amountPaise: inv.totalPaise,
        method: 'razorpay',
        status: 'created',
        gatewayOrderId: orderId,
        recordedBy: actor?.userId as string,
      },
    });
    const testPaymentId = `pay_test_${randomBytes(8).toString('hex')}`;
    return {
      mode,
      orderId,
      amountPaise: inv.totalPaise,
      currency: 'INR' as const,
      keyId: mode === 'razorpay' ? (process.env.RAZORPAY_KEY_ID as string) : null,
      test: mode === 'mock' ? { paymentId: testPaymentId, signature: sign(mode, orderId, testPaymentId) } : null,
    };
  },
});

route(paymentsRouter, {
  method: 'POST',
  path: '/verify',
  summary: 'Confirm a gateway payment (signature always checked; idempotent)',
  action: 'billing.pay',
  resource: ['invoice', 'body.invoiceId'],
  body: z.strictObject({
    invoiceId: Id,
    orderId: z.string().min(6).max(100),
    paymentId: z.string().min(6).max(100),
    signature: z.string().regex(/^[0-9a-f]{64}$/, 'invalid signature'),
  }),
  status: 200,
  response: z.object({ invoice: Invoice, paymentId: z.string(), test: z.boolean() }),
  handler: async ({ db, body }) => {
    const mode = paymentsMode();
    if (mode === 'off') throw new AppError(503, 'PAYMENTS_UNAVAILABLE', 'Online payment is not available');
    if (!sameHex(sign(mode, body.orderId, body.paymentId), body.signature))
      throw new AppError(400, 'INVALID_SIGNATURE', 'The payment could not be verified');
    const inv = await lockInvoice(db, body.invoiceId);
    const payment = await db.invoicePayment.findFirst({
      where: { invoiceId: inv.id, gatewayOrderId: body.orderId },
      select: { id: true, status: true, gatewayPaymentId: true, amountPaise: true },
    });
    if (!payment) throw notFound('Payment order');
    // The same confirmation twice (e.g. the webhook won the race) is not an error.
    if (payment.status === 'captured' && payment.gatewayPaymentId === body.paymentId) {
      const current = await db.invoice.findUniqueOrThrow({ where: { id: inv.id }, select: invoiceSelect });
      return { invoice: invoiceView(current), paymentId: body.paymentId, test: mode === 'mock' };
    }
    payable(inv.status);
    if (payment.amountPaise !== inv.totalPaise)
      throw conflict('AMOUNT_MISMATCH', 'The invoice changed; start the payment again');
    const now = new Date();
    await db.invoicePayment.update({
      where: { id: payment.id },
      data: { status: 'captured', gatewayPaymentId: body.paymentId, capturedAt: now },
    });
    const updated = await db.invoice.update({
      where: { id: inv.id },
      data: {
        status: 'paid',
        paidAt: now,
        paymentMethod: mode === 'mock' ? 'test' : 'razorpay',
        paymentReference: body.paymentId,
        version: { increment: 1 },
      },
      select: invoiceSelect,
    });
    await notifyPatientOf(
      db,
      inv.patientId,
      inv.hospitalId,
      mode === 'mock' ? 'TEST payment recorded' : 'Payment confirmed',
      `${mode === 'mock' ? 'TEST PAYMENT (no money moved): ' : ''}${formatInr(inv.totalPaise)} for invoice ${updated.invoiceNumber}.`,
    );
    return { invoice: invoiceView(updated), paymentId: body.paymentId, test: mode === 'mock' };
  },
});

// Raw body captured by express.json's verify hook (app.js) for this path only.
type RawRequest = Request & { rawBody?: Buffer };

route(paymentsRouter, {
  method: 'POST',
  path: '/webhook/razorpay',
  summary: 'Razorpay webhook (signed; each event id is applied once)',
  public: 'payment gateway server-to-server callback, authenticated by its HMAC signature',
  body: z.looseObject({
    event: z.string().max(100),
    payload: z
      .looseObject({
        payment: z.looseObject({
          entity: z.looseObject({ id: z.string().max(100), order_id: z.string().max(100), amount: z.number().int() }),
        }),
      })
      .optional(),
  }),
  status: 200,
  response: z.object({ outcome: z.string() }),
  handler: async ({ db, req }) => {
    const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
    const raw = (req as RawRequest).rawBody;
    if (!secret || paymentsMode() !== 'razorpay')
      throw new AppError(503, 'PAYMENTS_UNAVAILABLE', 'Webhooks are not enabled');
    const given = req.get('x-razorpay-signature') ?? '';
    if (!raw || !sameHex(createHmac('sha256', secret).update(raw).digest('hex'), given))
      throw new AppError(401, 'INVALID_SIGNATURE', 'Signature mismatch');
    const eventId = req.get('x-razorpay-event-id');
    if (!eventId) throw badRequest('x-razorpay-event-id is required');
    const body = req.body as {
      event: string;
      payload?: { payment?: { entity?: { id: string; order_id: string; amount: number } } };
    };
    const p = body.payload?.payment?.entity;
    const [row] = await db.$queryRaw<Array<{ outcome: string }>>`
      SELECT mv_payment_webhook('razorpay', ${eventId}, ${body.event}, ${createHash('sha256').update(raw).digest('hex')},
                                ${p?.order_id ?? null}, ${p?.id ?? null}, ${p?.amount ?? null}::int) AS outcome`;
    return { outcome: row?.outcome ?? 'unknown' };
  },
});
