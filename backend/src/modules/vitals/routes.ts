// /api/v1/vitals — vitals recorded outside an encounter, by a nurse or doctor (brief §8.1
// "Vitals entry"; Phase 13 journey "nurse recording vitals"). The set, its LOINC codes, units and
// valid ranges are the GENERAL form's own vitals fields (clinical-core), so a value recorded here
// is exactly what an encounter would record. Readings are clinical observations (provenance
// authored), need ENCOUNTERS consent (or break-glass) like every clinical write, and are
// access-audited; they are never edited or deleted — a correction is a new reading.
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { GENERAL_ENCOUNTER } from '@medivault/clinical-core/forms/general';
import { valueProblem } from '@medivault/clinical-core/fields';
import { guardedRouter } from '../../platform/http/policy.ts';
import { Id, Iso, route } from '../../platform/http/route.ts';
import { badRequest } from '../../platform/http/errors.ts';

export const vitalsRouter = guardedRouter('backend/src/modules/vitals/routes.ts');

/** The GENERAL form's vitals: id → definition (code, unit, range). */
export const VITALS = GENERAL_ENCOUNTER.fields.filter(
  (f) => f.section === 'vitals' && f.storage.kind === 'observation' && f.editable !== false && !f.computed,
);
const byId = new Map(VITALS.map((f) => [f.id, f]));
const codeOf = (f: (typeof VITALS)[number]) => {
  const code = f.storage.kind === 'observation' ? f.storage.code : '';
  const [system, value] = code.split(':') as [string, string];
  return { system, value };
};

const MAX_BACKDATE_MS = 24 * 3600_000;

const Reading = z.object({
  id: z.string(),
  field: z.string(),
  label: z.string(),
  code: z.string(),
  value: z.number(),
  unit: z.string().nullable(),
  effectiveAt: Iso,
  enteredBy: z.string(),
  encounterId: z.string().nullable(),
});
const select = {
  id: true,
  code: true,
  display: true,
  valueNumeric: true,
  unit: true,
  effectiveAt: true,
  enteredBy: true,
  encounterId: true,
} as const satisfies Prisma.ClinicalObservationSelect;
const codeToField = new Map(VITALS.map((f) => [codeOf(f).value, f]));
const toReading = (r: Prisma.ClinicalObservationGetPayload<{ select: typeof select }>) => ({
  id: r.id,
  field: codeToField.get(r.code)?.id ?? r.code,
  label: r.display,
  code: r.code,
  value: Number(r.valueNumeric),
  unit: r.unit,
  effectiveAt: r.effectiveAt,
  enteredBy: r.enteredBy,
  encounterId: r.encounterId,
});

route(vitalsRouter, {
  method: 'GET',
  path: '/fields',
  summary: 'The vitals that can be recorded, with their units and valid ranges (the GENERAL form’s)',
  action: 'vitals.write',
  resource: 'none',
  response: z.array(
    z.object({
      id: z.string(),
      label: z.string(),
      unit: z.string().nullable(),
      min: z.number().nullable(),
      max: z.number().nullable(),
      integer: z.boolean(),
    }),
  ),
  handler: async () =>
    VITALS.map((f) => {
      const v = f.value.type === 'number' ? f.value : null;
      return {
        id: f.id,
        label: f.label,
        unit: f.unit ?? null,
        min: v?.min ?? null,
        max: v?.max ?? null,
        integer: !!v?.integer,
      };
    }),
});

route(vitalsRouter, {
  method: 'POST',
  path: '/patients/:patientId',
  summary: 'Record a set of vitals for a patient (nurse or doctor; ENCOUNTERS consent or break-glass)',
  action: 'vitals.write',
  resource: ['patient', 'params.patientId'],
  params: z.strictObject({ patientId: Id }),
  body: z.strictObject({
    /** Field id (e.g. vitals.pulse) → value, in the field's unit. */
    readings: z.record(z.string(), z.number()).refine((r) => Object.keys(r).length > 0, 'Record at least one vital'),
    /** When they were taken; default now, at most 24 hours back. */
    effectiveAt: z.iso.datetime().optional(),
  }),
  status: 201,
  response: z.array(Reading),
  handler: async ({ db, actor, resource, body }) => {
    const effectiveAt = body.effectiveAt ? new Date(body.effectiveAt) : new Date();
    const now = Date.now();
    if (effectiveAt.getTime() > now + 60_000) throw badRequest('The time taken cannot be in the future');
    if (effectiveAt.getTime() < now - MAX_BACKDATE_MS)
      throw badRequest('Vitals older than 24 hours belong in an encounter');
    const problems: Record<string, string> = {};
    for (const [id, value] of Object.entries(body.readings)) {
      const f = byId.get(id);
      if (!f) problems[id] = 'Not a vital that can be recorded here';
      else {
        const p = valueProblem(f.value, value);
        if (p) problems[id] = p;
      }
    }
    if (Object.keys(problems).length) throw badRequest('Some readings are not valid', { fields: problems });
    const hospitalId = actor?.activeHospitalId as string;
    const created = [];
    for (const [id, value] of Object.entries(body.readings)) {
      const f = byId.get(id) as (typeof VITALS)[number];
      const { system, value: code } = codeOf(f);
      created.push(
        await db.clinicalObservation.create({
          data: {
            hospitalId,
            patientId: resource?.patientId as string,
            codeSystem: system,
            code,
            display: f.label,
            valueNumeric: value,
            unit: f.unit ?? null,
            effectiveAt,
            provenance: 'P6_AUTHORED',
            enteredBy: actor?.userId as string,
          },
          select,
        }),
      );
    }
    return created.map(toReading);
  },
});

route(vitalsRouter, {
  method: 'GET',
  path: '/patients/:patientId',
  summary: 'A patient’s recent vitals at this hospital, newest first (encounter readings included)',
  action: 'encounter.read',
  resource: ['patient', 'params.patientId'],
  params: z.strictObject({ patientId: Id }),
  query: z.strictObject({ limit: z.coerce.number().int().min(1).max(100).default(30) }),
  response: z.array(Reading),
  handler: async ({ db, resource, query }) => {
    const rows = await db.clinicalObservation.findMany({
      where: { patientId: resource?.patientId as string, codeSystem: 'LOINC', code: { in: [...codeToField.keys()] } },
      orderBy: { effectiveAt: 'desc' },
      take: query.limit,
      select,
    });
    return rows.map(toReading);
  },
});
