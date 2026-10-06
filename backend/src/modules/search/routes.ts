// GET /api/v1/search?q= — find a patient (brief §7.0.11) by MRN, phone (normalised to
// E.164), ABHA number or address, appointment date, coded diagnosis (ICD-10) or name
// (trigram; at least 3 characters), optionally narrowed to a workspace. Only patients with a
// care relationship to the actor's active hospital are searched; clinicians additionally see
// only patients whose consent (or break-glass) covers their demographics. Rate-limited; the
// policy layer writes one access-audit row per search with the result count.
import { z } from 'zod';
import { guardedRouter } from '../../platform/http/policy.ts';
import { route } from '../../platform/http/route.ts';
import { badRequest } from '../../platform/http/errors.ts';
import { CLINICAL_ROLES } from '../../platform/authz/actions.ts';
import { consentedPatientIds, type ActorContext } from '../../platform/authz/engine.ts';
import { ageOn } from '../patients/routes.ts';
import { classify, MATCHED, type Matched } from './classify.ts';

export const searchRouter = guardedRouter('backend/src/modules/search/routes.ts');

const WORKSPACES = ['NUTRITION', 'DERMATOLOGY', 'DENTISTRY', 'PSYCHOLOGY', 'PHYSIOTHERAPY', 'GENERAL'] as const;

const Result = z.object({
  patientId: z.string(),
  uniquePatientId: z.string(),
  fullName: z.string(),
  ageYears: z.number().int().nullable(),
  sex: z.string().nullable(),
  phoneLast4: z.string().nullable(),
  matchedOn: z.enum(MATCHED),
});

route(searchRouter, {
  method: 'GET',
  path: '/',
  summary: 'Find a patient in my hospital (MRN, phone, ABHA, appointment date, ICD-10 code or name)',
  action: 'patient.search',
  resource: 'tenant',
  rateLimit: 'search',
  query: z.strictObject({
    q: z.string().trim().min(1).max(100).optional(),
    workspace: z.enum(WORKSPACES).optional(),
    limit: z.coerce.number().int().min(1).max(50).default(20),
  }),
  response: z.array(Result),
  handler: async ({ db, actor, query }) => {
    const a = actor as ActorContext;
    const hospitalId = a.activeHospitalId as string;
    if (!query.q && !query.workspace) throw badRequest('Enter something to search for');
    const c = query.q ? classify(query.q) : null;
    if (c?.kind === 'name' && c.value.length < 3) throw badRequest('Type at least 3 characters of the name');
    const ws = query.workspace ?? null;
    // Parameters are bound; each branch is a fixed predicate selected by the classifier.
    const rows = await db.$queryRaw<
      Array<{
        id: string;
        uniquePatientId: string;
        fullName: string;
        dob: Date | null;
        gender: string | null;
        phone: string | null;
        score: number;
      }>
    >`
      SELECT p.id, p."uniquePatientId", p."fullName", p.dob, p.gender, p.phone,
             CASE WHEN ${c?.kind ?? null} = 'name' THEN similarity(p."fullName", ${c?.value ?? ''}) ELSE 1 END AS score
      FROM patients p
      WHERE p."deletedAt" IS NULL
        AND mv_patient_at_hospital(p.id, ${hospitalId})
        AND (${c === null}
          OR (${c?.kind ?? null} = 'mrn' AND p."uniquePatientId" = ${c?.value ?? null})
          OR (${c?.kind ?? null} = 'phone' AND (p.phone = ${c?.value ?? null} OR p."alternatePhone" = ${c?.value ?? null}))
          OR (${c?.kind ?? null} = 'abha' AND (regexp_replace(coalesce(p."abhaNumber", ''), '\\D', '', 'g') = ${c?.value ?? null}
                                              OR lower(p."abhaAddress") = ${c?.value ?? null}))
          OR (${c?.kind ?? null} = 'appointment_date' AND EXISTS (
                SELECT 1 FROM appointments ap WHERE ap."patientId" = p.id AND ap."hospitalId" = ${hospitalId}
                  AND ap."deletedAt" IS NULL AND (ap."startsAt" AT TIME ZONE 'Asia/Kolkata')::date = ${c?.value ?? null}::date))
          OR (${c?.kind ?? null} = 'diagnosis' AND EXISTS (
                SELECT 1 FROM diagnoses d JOIN clinical_record_versions v ON v.id = d."recordVersionId"
                WHERE d."patientId" = p.id AND d."hospitalId" = ${hospitalId} AND v.sealed AND d."icd10Code" = ${c?.value ?? null}))
          OR (${c?.kind ?? null} = 'name' AND (p."fullName" ILIKE '%' || ${c?.value ?? ''} || '%' OR similarity(p."fullName", ${c?.value ?? ''}) >= 0.3)))
        AND (${ws}::text IS NULL OR EXISTS (
              SELECT 1 FROM encounters e WHERE e."patientId" = p.id AND e."hospitalId" = ${hospitalId} AND e.workspace::text = ${ws}))
      ORDER BY score DESC, p."fullName" ASC, p.id ASC
      LIMIT ${query.limit}`;

    // Clinicians: only patients whose consent (or break-glass) covers demographics for them.
    let visible = rows;
    if (CLINICAL_ROLES.includes(a.role)) {
      const ok = await consentedPatientIds(
        db,
        a,
        'DEMOGRAPHICS',
        rows.map((r) => r.id),
      );
      visible = rows.filter((r) => ok.has(r.id));
    }
    const today = new Date().toISOString().slice(0, 10);
    return visible.map((r) => ({
      patientId: r.id,
      uniquePatientId: r.uniquePatientId,
      fullName: r.fullName,
      ageYears: r.dob ? ageOn(r.dob.toISOString().slice(0, 10), today) : null,
      sex: r.gender?.toLowerCase() ?? null,
      phoneLast4: r.phone ? r.phone.slice(-4) : null,
      matchedOn: (c?.kind ?? 'workspace') as Matched,
    }));
  },
});
