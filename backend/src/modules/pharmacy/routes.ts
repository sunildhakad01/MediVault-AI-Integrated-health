// /api/v1/pharmacy — the active hospital's stock (B-32). Quantity is never
// written directly: every change is a ledger movement (pharmacy_stock_movements,
// append-only) applied with one atomic `quantity = quantity ± n` that refuses to
// go below zero. Dispensing a controlled substance records the patient, the
// prescription / prescriber, the dispenser and a different staff member as witness.
import { z } from 'zod';
import type { Prisma, StockMovementKind } from '@prisma/client';
import { guardedRouter } from '../../platform/http/policy.ts';
import { cursorArgs, DateOnly, Id, Iso, IsoOpt, page, route } from '../../platform/http/route.ts';
import { badRequest, conflict, notFound } from '../../platform/http/errors.ts';
import { toDateOnly } from '../../platform/time/zoned.ts';

export const pharmacyRouter = guardedRouter('backend/src/modules/pharmacy/routes.ts');

const Item = z.object({
  id: z.string(),
  name: z.string(),
  category: z.enum(['medicine', 'consumable', 'equipment']),
  controlled: z.boolean(),
  batchNumber: z.string().nullable(),
  expiryDate: z.string().nullable(),
  quantity: z.number().int(),
  reorderLevel: z.number().int(),
  unitPricePaise: z.number().int(),
  lowStock: z.boolean(),
  expiringSoon: z.boolean(),
  version: z.number().int(),
  updatedAt: Iso,
});
const itemSelect = {
  id: true,
  name: true,
  category: true,
  controlled: true,
  batchNumber: true,
  expiryDate: true,
  quantity: true,
  reorderLevel: true,
  unitPricePaise: true,
  version: true,
  updatedAt: true,
} as const satisfies Prisma.PharmacyItemSelect;
type ItemRow = Prisma.PharmacyItemGetPayload<{ select: typeof itemSelect }>;
const SIXTY_DAYS = 60 * 86_400_000;
const itemView = (i: ItemRow) => ({
  ...i,
  expiryDate: i.expiryDate ? i.expiryDate.toISOString().slice(0, 10) : null,
  lowStock: i.quantity <= i.reorderLevel,
  expiringSoon: !!i.expiryDate && i.expiryDate.getTime() < Date.now() + SIXTY_DAYS,
});

const Movement = z.object({
  id: z.string(),
  kind: z.enum(['receive', 'dispense', 'adjust', 'expire', 'return']),
  quantityDelta: z.number().int(),
  balanceAfter: z.number().int(),
  reason: z.string().nullable(),
  patientId: z.string().nullable(),
  prescriptionId: z.string().nullable(),
  prescriberDoctorId: z.string().nullable(),
  dispensedBy: z.string(),
  witnessedBy: z.string().nullable(),
  createdAt: Iso,
});

const tenant = (actor: { activeHospitalId: string | null } | null) => actor?.activeHospitalId as string;
const ItemParams = z.strictObject({ id: Id });
const onItem = { action: 'pharmacy.write', resource: ['pharmacy_item', 'params.id'] } as {
  action: 'pharmacy.write';
  resource: ['pharmacy_item', string];
};

/** Applies one movement atomically; returns the new balance or throws INSUFFICIENT_STOCK. */
async function move(
  db: Prisma.TransactionClient,
  hospitalId: string,
  itemId: string,
  delta: number,
  entry: Omit<
    Prisma.PharmacyStockMovementUncheckedCreateInput,
    'hospitalId' | 'itemId' | 'quantityDelta' | 'balanceAfter'
  >,
) {
  const rows = await db.$queryRaw<Array<{ quantity: number }>>`
    UPDATE pharmacy_items SET quantity = quantity + ${delta}, version = version + 1, "updatedAt" = now()
    WHERE id = ${itemId} AND "hospitalId" = ${hospitalId} AND "deletedAt" IS NULL AND quantity + ${delta} >= 0
    RETURNING quantity`;
  const row = rows[0];
  if (!row) {
    const exists = await db.pharmacyItem.findFirst({
      where: { id: itemId, hospitalId, deletedAt: null },
      select: { quantity: true },
    });
    if (!exists) throw notFound('Item');
    throw conflict('INSUFFICIENT_STOCK', `Only ${exists.quantity} in stock`, { available: exists.quantity });
  }
  await db.pharmacyStockMovement.create({
    data: { ...entry, hospitalId, itemId, quantityDelta: delta, balanceAfter: row.quantity },
  });
  return row.quantity;
}

route(pharmacyRouter, {
  method: 'GET',
  path: '/items',
  summary: 'Stock of the active hospital (low-stock and expiring flags)',
  action: 'pharmacy.read',
  resource: 'tenant',
  paginated: true,
  response: z.array(Item),
  handler: async ({ db, actor, page: p }) => {
    const rows = await db.pharmacyItem.findMany({
      where: { hospitalId: tenant(actor), deletedAt: null },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      select: itemSelect,
      ...cursorArgs(p),
    });
    return page(rows.map(itemView), p.take);
  },
});

route(pharmacyRouter, {
  method: 'POST',
  path: '/items',
  summary: 'Add a stock item (opening quantity is recorded as a receipt)',
  action: 'pharmacy.write',
  resource: 'tenant',
  idempotent: true,
  body: z.strictObject({
    name: z.string().trim().min(2).max(200),
    category: z.enum(['medicine', 'consumable', 'equipment']).default('medicine'),
    controlled: z.boolean().default(false),
    batchNumber: z.string().trim().max(64).optional(),
    expiryDate: DateOnly.optional(),
    reorderLevel: z.number().int().min(0).max(100_000).default(10),
    unitPricePaise: z.number().int().min(0).max(100_000_000).default(0),
    openingQuantity: z.number().int().min(0).max(1_000_000).default(0),
  }),
  response: Item,
  handler: async ({ db, actor, body }) => {
    const hospitalId = tenant(actor);
    const { openingQuantity, expiryDate, ...rest } = body;
    const item = await db.pharmacyItem.create({
      data: { ...rest, hospitalId, quantity: 0, expiryDate: expiryDate ? toDateOnly(expiryDate) : null },
      select: { id: true },
    });
    if (openingQuantity > 0)
      await move(db, hospitalId, item.id, openingQuantity, {
        kind: 'receive',
        reason: 'Opening stock',
        dispensedBy: actor?.userId as string,
      });
    return itemView(await db.pharmacyItem.findUniqueOrThrow({ where: { id: item.id }, select: itemSelect }));
  },
});

route(pharmacyRouter, {
  method: 'PUT',
  path: '/items/:id',
  summary: 'Edit item details (not the quantity — use a movement)',
  ...onItem,
  params: ItemParams,
  body: z.strictObject({
    version: z.number().int().min(1),
    name: z.string().trim().min(2).max(200).optional(),
    category: z.enum(['medicine', 'consumable', 'equipment']).optional(),
    controlled: z.boolean().optional(),
    batchNumber: z.string().trim().max(64).nullable().optional(),
    expiryDate: DateOnly.nullable().optional(),
    reorderLevel: z.number().int().min(0).max(100_000).optional(),
    unitPricePaise: z.number().int().min(0).max(100_000_000).optional(),
  }),
  response: Item,
  handler: async ({ db, actor, params, body }) => {
    const { version, expiryDate, ...rest } = body;
    const { count } = await db.pharmacyItem.updateMany({
      where: { id: params.id, hospitalId: tenant(actor), deletedAt: null, version },
      data: {
        ...rest,
        ...(expiryDate !== undefined && { expiryDate: expiryDate ? toDateOnly(expiryDate) : null }),
        version: { increment: 1 },
      },
    });
    if (!count) {
      const exists = await db.pharmacyItem.count({ where: { id: params.id, deletedAt: null } });
      if (!exists) throw notFound('Item');
      throw conflict('STALE_VERSION', 'The item changed elsewhere. Reload and try again.');
    }
    return itemView(await db.pharmacyItem.findUniqueOrThrow({ where: { id: params.id }, select: itemSelect }));
  },
});

const IN: readonly StockMovementKind[] = ['receive', 'return'];

route(pharmacyRouter, {
  method: 'POST',
  path: '/items/:id/movements',
  summary:
    'Record a stock movement (atomic; never below zero; controlled dispensing needs patient, prescriber and witness)',
  ...onItem,
  params: ItemParams,
  idempotent: true,
  body: z.strictObject({
    kind: z.enum(['receive', 'dispense', 'adjust', 'expire', 'return']),
    quantity: z.number().int().min(1).max(1_000_000),
    /** adjust only: which way the count is corrected. */
    direction: z.enum(['in', 'out']).optional(),
    reason: z.string().trim().max(500).optional(),
    patientId: Id.optional(),
    prescriptionId: Id.optional(),
    witnessUserId: Id.optional(),
  }),
  status: 200,
  response: z.object({ item: Item, movement: Movement }),
  handler: async ({ db, actor, params, body }) => {
    const hospitalId = tenant(actor);
    const item = await db.pharmacyItem.findFirst({
      where: { id: params.id, hospitalId, deletedAt: null },
      select: { controlled: true },
    });
    if (!item) throw notFound('Item');
    if (body.kind === 'adjust' && (!body.direction || !body.reason))
      throw badRequest('An adjustment needs a direction and a reason');
    if ((body.kind === 'expire' || body.kind === 'return') && !body.reason) throw badRequest('Give a reason');

    let patientId: string | null = null;
    let prescriberDoctorId: string | null = null;
    if (body.patientId) {
      const p = await db.patient.findFirst({
        where: { OR: [{ id: body.patientId }, { uniquePatientId: body.patientId }] },
        select: { id: true },
      });
      if (!p) throw notFound('Patient');
      patientId = p.id;
    }
    if (body.prescriptionId) {
      const rx = await db.prescription.findFirst({
        where: { id: body.prescriptionId, hospitalId, status: 'ISSUED', deletedAt: null },
        select: { patientId: true, doctorId: true },
      });
      if (!rx || (patientId && rx.patientId !== patientId))
        throw badRequest('The prescription must be this patient’s, at this hospital');
      patientId ??= rx.patientId;
      prescriberDoctorId = rx.doctorId;
    }
    if (body.kind === 'dispense' && item.controlled) {
      if (!patientId || !prescriberDoctorId)
        throw badRequest('Controlled substances need the patient and the prescription');
      if (!body.witnessUserId || body.witnessUserId === actor?.userId)
        throw badRequest('Controlled substances need a witness other than the dispenser');
      const witness = await db.hospitalMembership.count({
        where: { userId: body.witnessUserId, hospitalId, status: 'ACTIVE' },
      });
      if (!witness) throw badRequest('The witness must be active staff of this hospital');
    }

    const sign = body.kind === 'adjust' ? (body.direction === 'in' ? 1 : -1) : IN.includes(body.kind) ? 1 : -1;
    await move(db, hospitalId, params.id, sign * body.quantity, {
      kind: body.kind,
      reason: body.reason ?? null,
      patientId,
      prescriptionId: body.prescriptionId ?? null,
      prescriberDoctorId,
      dispensedBy: actor?.userId as string,
      witnessedBy: body.witnessUserId ?? null,
    });
    const [itemRow, movement] = await Promise.all([
      db.pharmacyItem.findUniqueOrThrow({ where: { id: params.id }, select: itemSelect }),
      db.pharmacyStockMovement.findFirstOrThrow({ where: { itemId: params.id }, orderBy: { createdAt: 'desc' } }),
    ]);
    return { item: itemView(itemRow), movement };
  },
});

route(pharmacyRouter, {
  method: 'GET',
  path: '/items/:id/movements',
  summary: 'The stock ledger of an item',
  action: 'pharmacy.read',
  resource: ['pharmacy_item', 'params.id'],
  params: ItemParams,
  paginated: true,
  response: z.array(Movement),
  handler: async ({ db, params, page: p }) => {
    const rows = await db.pharmacyStockMovement.findMany({
      where: { itemId: params.id },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      ...cursorArgs(p),
    });
    return page(rows, p.take);
  },
});

route(pharmacyRouter, {
  method: 'POST',
  path: '/items/:id/remove',
  summary: 'Remove an item from the list (history kept; only when no stock is left)',
  ...onItem,
  params: ItemParams,
  body: z.strictObject({ reason: z.string().trim().min(3).max(500) }),
  status: 200,
  response: z.object({ ok: z.literal(true), removedAt: IsoOpt }),
  handler: async ({ db, actor, params, body }) => {
    const removedAt = new Date();
    const { count } = await db.pharmacyItem.updateMany({
      where: { id: params.id, hospitalId: tenant(actor), deletedAt: null, quantity: 0 },
      data: {
        deletedAt: removedAt,
        deletedBy: actor?.userId as string,
        deleteReason: body.reason,
        version: { increment: 1 },
      },
    });
    if (!count) {
      const item = await db.pharmacyItem.findFirst({
        where: { id: params.id, deletedAt: null },
        select: { quantity: true },
      });
      if (!item) throw notFound('Item');
      throw conflict('STOCK_REMAINING', `Record the remaining ${item.quantity} as expired or returned first`);
    }
    return { ok: true as const, removedAt };
  },
});
