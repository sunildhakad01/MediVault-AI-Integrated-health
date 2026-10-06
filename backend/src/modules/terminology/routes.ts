// GET /api/v1/terminology/search — coded concepts for the CodedSearch control (brief
// §7.0.12). Reads only what the human-supplied importer loaded (`terminology_concepts`);
// nothing is invented. An empty result with `imported: false` tells the screen that the code
// system has not been imported yet, so the clinician records an uncoded reason instead.
import { z } from 'zod';
import { guardedRouter } from '../../platform/http/policy.ts';
import { route } from '../../platform/http/route.ts';

export const terminologyRouter = guardedRouter('backend/src/modules/terminology/routes.ts');

const SYSTEMS = ['ICD10', 'SNOMED', 'LOINC', 'ATC'] as const;

route(terminologyRouter, {
  method: 'GET',
  path: '/search',
  summary: 'Search imported code systems by code or words (for coded entry)',
  action: 'terminology.read',
  resource: 'none',
  rateLimit: 'search',
  query: z.strictObject({
    system: z.enum(SYSTEMS),
    q: z.string().trim().min(2).max(100),
    limit: z.coerce.number().int().min(1).max(25).default(10),
  }),
  response: z.object({
    imported: z.boolean(),
    concepts: z.array(z.object({ system: z.string(), code: z.string(), display: z.string(), version: z.string() })),
  }),
  handler: async ({ db, query }) => {
    const imported = !!(await db.terminologyConcept.findFirst({
      where: { system: query.system, active: true },
      select: { code: true },
    }));
    if (!imported) return { imported, concepts: [] };
    const code = query.q.toUpperCase();
    const rows = await db.$queryRaw<Array<{ system: string; code: string; display: string; version: string }>>`
      SELECT system::text AS system, code, display, version
      FROM terminology_concepts
      WHERE system = ${query.system}::"TerminologySystem" AND active
        AND (upper(code) LIKE ${`${code}%`} OR display ILIKE ${`%${query.q}%`} OR similarity(display, ${query.q}) >= 0.3)
      ORDER BY (upper(code) = ${code}) DESC, (upper(code) LIKE ${`${code}%`}) DESC, similarity(display, ${query.q}) DESC, code ASC
      LIMIT ${query.limit}`;
    return { imported, concepts: rows };
  },
});
