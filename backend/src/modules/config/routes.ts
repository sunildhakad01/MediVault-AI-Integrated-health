// /api/v1/config — reference lists used by forms (public reads, platform-admin
// writes), each hospital's lab-test catalogue, and typed platform settings.
// Reference rows are deactivated, never deleted.
import { z } from 'zod';
import { guardedRouter } from '../../platform/http/policy.ts';
import { Id, Iso, route } from '../../platform/http/route.ts';
import { conflict, notFound } from '../../platform/http/errors.ts';

export const configRouter = guardedRouter('backend/src/modules/config/routes.ts');

const Name = z.string().trim().min(2).max(120);
const Ok = z.object({ ok: z.literal(true) });
const ok = { ok: true as const };
const IdParams = z.strictObject({ id: Id });

// ── Specializations ──────────────────────────────────────────────────────────

const Specialization = z.object({ id: z.string(), name: z.string(), isActive: z.boolean() });
const specSelect = { id: true, name: true, isActive: true } as const;

/** Reference catalogues are short admin-curated lists; the bound only guards against runaway data. */
const CATALOGUE_MAX = 500;

route(configRouter, {
  method: 'GET',
  path: '/specializations',
  summary: 'Active specializations (registration and booking forms)',
  public: 'reference data for forms: specializations',
  rateLimit: 'search',
  response: z.array(Specialization),
  handler: ({ db }) =>
    db.specialization.findMany({
      where: { isActive: true },
      orderBy: { name: 'asc' },
      select: specSelect,
      take: CATALOGUE_MAX,
    }),
});

route(configRouter, {
  method: 'POST',
  path: '/specializations',
  summary: 'Add a specialization',
  action: 'platform.registries',
  resource: 'none',
  body: z.strictObject({ name: Name }),
  response: Specialization,
  handler: async ({ db, body }) => {
    const existing = await db.specialization.findFirst({ where: { name: { equals: body.name, mode: 'insensitive' } } });
    if (existing) throw conflict('ALREADY_EXISTS', 'This specialization already exists');
    return db.specialization.create({ data: { name: body.name }, select: specSelect });
  },
});

route(configRouter, {
  method: 'PUT',
  path: '/specializations/:id',
  summary: 'Rename or (re)activate a specialization',
  action: 'platform.registries',
  resource: 'none',
  params: IdParams,
  body: z.strictObject({ name: Name.optional(), isActive: z.boolean().optional() }),
  response: Specialization,
  handler: ({ db, params, body }) =>
    db.specialization.update({ where: { id: params.id }, data: body, select: specSelect }),
});

route(configRouter, {
  method: 'DELETE',
  path: '/specializations/:id',
  summary: 'Deactivate a specialization',
  action: 'platform.registries',
  resource: 'none',
  params: IdParams,
  status: 200,
  response: Ok,
  handler: async ({ db, params }) => {
    await db.specialization.update({ where: { id: params.id }, data: { isActive: false } });
    return ok;
  },
});

// ── Departments ──────────────────────────────────────────────────────────────

const Department = z.object({ id: z.string(), name: z.string(), hospitalId: z.string().nullable() });
const deptSelect = { id: true, name: true, hospitalId: true } as const;

route(configRouter, {
  method: 'GET',
  path: '/departments',
  summary: 'Department names (platform-wide, plus a hospital’s own when hospitalId is given)',
  public: 'reference data for forms: department names',
  rateLimit: 'search',
  query: z.strictObject({ hospitalId: Id.optional() }),
  response: z.array(Department),
  handler: ({ db, query }) =>
    db.configDepartment.findMany({
      where: {
        isActive: true,
        OR: [{ hospitalId: null }, ...(query.hospitalId ? [{ hospitalId: query.hospitalId }] : [])],
      },
      orderBy: { name: 'asc' },
      select: deptSelect,
      take: CATALOGUE_MAX,
    }),
});

route(configRouter, {
  method: 'POST',
  path: '/departments',
  summary: 'Add a platform-wide department name',
  action: 'platform.registries',
  resource: 'none',
  body: z.strictObject({ name: Name }),
  response: Department,
  handler: ({ db, body }) =>
    db.configDepartment.create({ data: { name: body.name, hospitalId: null }, select: deptSelect }),
});

route(configRouter, {
  method: 'DELETE',
  path: '/departments/:id',
  summary: 'Deactivate a department name',
  action: 'platform.registries',
  resource: 'none',
  params: IdParams,
  status: 200,
  response: Ok,
  handler: async ({ db, params }) => {
    await db.configDepartment.update({ where: { id: params.id }, data: { isActive: false } });
    return ok;
  },
});

// ── Insurance providers ──────────────────────────────────────────────────────

const Provider = z.object({
  id: z.string(),
  name: z.string(),
  contactEmail: z.string().nullable(),
  isActive: z.boolean(),
});
const providerSelect = { id: true, name: true, contactEmail: true, isActive: true } as const;
const ProviderBody = z.strictObject({
  name: Name,
  contactEmail: z.email().max(254).nullable().optional(),
});

route(configRouter, {
  method: 'GET',
  path: '/insurance-providers',
  summary: 'Active insurance providers / TPAs',
  public: 'reference data for forms: insurance providers',
  rateLimit: 'search',
  response: z.array(Provider),
  handler: ({ db }) =>
    db.insuranceProvider.findMany({
      where: { isActive: true },
      orderBy: { name: 'asc' },
      select: providerSelect,
      take: CATALOGUE_MAX,
    }),
});

route(configRouter, {
  method: 'POST',
  path: '/insurance-providers',
  summary: 'Add an insurance provider',
  action: 'platform.registries',
  resource: 'none',
  body: ProviderBody,
  response: Provider,
  handler: ({ db, body }) =>
    db.insuranceProvider.create({
      data: { name: body.name, contactEmail: body.contactEmail ?? null },
      select: providerSelect,
    }),
});

route(configRouter, {
  method: 'PUT',
  path: '/insurance-providers/:id',
  summary: 'Edit an insurance provider',
  action: 'platform.registries',
  resource: 'none',
  params: IdParams,
  body: ProviderBody.partial().extend({ isActive: z.boolean().optional() }),
  response: Provider,
  handler: ({ db, params, body }) =>
    db.insuranceProvider.update({ where: { id: params.id }, data: body, select: providerSelect }),
});

route(configRouter, {
  method: 'DELETE',
  path: '/insurance-providers/:id',
  summary: 'Deactivate an insurance provider',
  action: 'platform.registries',
  resource: 'none',
  params: IdParams,
  status: 200,
  response: Ok,
  handler: async ({ db, params }) => {
    await db.insuranceProvider.update({ where: { id: params.id }, data: { isActive: false } });
    return ok;
  },
});

// ── Platform settings (typed allow-list; unknown keys are rejected) ──────────

export const SETTINGS = {
  default_slot_duration: z.coerce.number().int().min(5).max(120),
  platform_fee_percent: z.coerce.number().min(0).max(30),
} as const;
type SettingKey = keyof typeof SETTINGS;
const SettingKeyEnum = z.enum(Object.keys(SETTINGS) as [SettingKey, ...SettingKey[]]);

route(configRouter, {
  method: 'GET',
  path: '/system',
  summary: 'Platform settings',
  action: 'platform.read',
  resource: 'none',
  response: z.record(z.string(), z.union([z.number(), z.null()])),
  handler: async ({ db }) => {
    const rows = await db.systemConfig.findMany({ where: { key: { in: Object.keys(SETTINGS) } } });
    const out: Record<string, number | null> = Object.fromEntries(Object.keys(SETTINGS).map((k) => [k, null]));
    for (const r of rows) {
      const parsed = SETTINGS[r.key as SettingKey].safeParse(r.value);
      out[r.key] = parsed.success ? parsed.data : null;
    }
    return out;
  },
});

route(configRouter, {
  method: 'PUT',
  path: '/system/:key',
  summary: 'Change a platform setting',
  action: 'platform.tenants',
  resource: 'none',
  params: z.strictObject({ key: SettingKeyEnum }),
  body: z.strictObject({ value: z.union([z.number(), z.string().max(20)]) }),
  response: z.object({ key: z.string(), value: z.number(), updatedAt: Iso }),
  handler: async ({ db, params, body, actor }) => {
    const value = SETTINGS[params.key].parse(body.value);
    const row = await db.systemConfig.upsert({
      where: { key: params.key },
      create: { key: params.key, value: String(value), updatedBy: actor?.userId ?? null },
      update: { value: String(value), updatedBy: actor?.userId ?? null },
    });
    return { key: row.key, value, updatedAt: row.updatedAt };
  },
});

// ── Lab-test catalogue (the active hospital's own; codes and prices are its own) ──

const LabTest = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  pricePaise: z.number().int(),
  turnaroundHours: z.number().int(),
  active: z.boolean(),
  version: z.number().int(),
});
const labTestSelect = {
  id: true,
  code: true,
  name: true,
  pricePaise: true,
  turnaroundHours: true,
  active: true,
  version: true,
} as const;
const LabTestBody = z.strictObject({
  code: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9][A-Z0-9_.-]{0,31}$/, 'use letters, digits, - _ .'),
  name: z.string().trim().min(2).max(200),
  pricePaise: z.number().int().min(0).max(100_000_000),
  turnaroundHours: z.number().int().min(1).max(2160),
  active: z.boolean().default(true),
});

route(configRouter, {
  method: 'GET',
  path: '/lab-tests',
  summary: 'The active hospital’s lab-test catalogue',
  action: 'hospital.read',
  resource: 'tenant',
  query: z.strictObject({ includeInactive: z.enum(['true', 'false']).optional() }),
  response: z.array(LabTest),
  handler: ({ db, actor, query }) =>
    db.labTest.findMany({
      where: {
        hospitalId: actor?.activeHospitalId as string,
        ...(query.includeInactive === 'true' ? {} : { active: true }),
      },
      orderBy: { name: 'asc' },
      take: 1000,
      select: labTestSelect,
    }),
});

route(configRouter, {
  method: 'POST',
  path: '/lab-tests',
  summary: 'Add a lab test to the catalogue',
  action: 'hospital.write',
  resource: 'tenant',
  body: LabTestBody,
  response: LabTest,
  handler: ({ db, actor, body }) =>
    db.labTest.create({
      data: { ...body, hospitalId: actor?.activeHospitalId as string, createdBy: actor?.userId as string },
      select: labTestSelect,
    }),
});

route(configRouter, {
  method: 'PUT',
  path: '/lab-tests/:id',
  summary: 'Edit a lab test (optimistic concurrency on version)',
  action: 'hospital.write',
  resource: 'tenant',
  params: IdParams,
  body: LabTestBody.partial().extend({ version: z.number().int().min(1) }),
  response: LabTest,
  handler: async ({ db, actor, params, body }) => {
    const { version, ...data } = body;
    const { count } = await db.labTest.updateMany({
      where: { id: params.id, hospitalId: actor?.activeHospitalId as string, version },
      data: { ...data, version: { increment: 1 } },
    });
    if (!count) {
      const exists = await db.labTest.count({ where: { id: params.id } });
      if (!exists) throw notFound('Lab test');
      throw conflict('STALE_VERSION', 'Someone else changed this test. Reload and try again.');
    }
    return db.labTest.findUniqueOrThrow({ where: { id: params.id }, select: labTestSelect });
  },
});

route(configRouter, {
  method: 'DELETE',
  path: '/lab-tests/:id',
  summary: 'Deactivate a lab test (past orders keep their reference)',
  action: 'hospital.write',
  resource: 'tenant',
  params: IdParams,
  status: 200,
  response: Ok,
  handler: async ({ db, actor, params }) => {
    const { count } = await db.labTest.updateMany({
      where: { id: params.id, hospitalId: actor?.activeHospitalId as string },
      data: { active: false, version: { increment: 1 } },
    });
    if (!count) throw notFound('Lab test');
    return ok;
  },
});
