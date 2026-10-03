// OpenAPI 3.1 document generated from the route registry (brief §6 Phase 5.14).
// Routes declared with the route builder carry their zod schemas; every other
// registered route is listed with its policy only. Written to
// packages/contracts/openapi.json by `npm run docs:gen`, served at
// /api/v1/openapi.json outside production.
import { z } from 'zod';
import type { RegisteredRoute } from './policy.ts';

type Json = Record<string, unknown>;

const toSchema = (s: unknown, io: 'input' | 'output'): Json | null => {
  if (!s || !(s instanceof z.ZodType)) return null;
  try {
    const out = z.toJSONSchema(s, { io, unrepresentable: 'any', target: 'draft-2020-12' }) as Json;
    delete out.$schema;
    return out;
  } catch {
    // A schema with no JSON form (e.g. a transform on output) is documented as free-form.
    return {};
  }
};

const ErrorEnvelope = {
  type: 'object',
  required: ['success', 'error'],
  properties: {
    success: { const: false },
    code: { type: 'string' },
    message: { type: 'string' },
    error: {
      type: 'object',
      required: ['code', 'message'],
      properties: {
        code: { type: 'string' },
        message: { type: 'string' },
        requestId: { type: 'string' },
        details: {},
      },
    },
  },
};

const toOpenApiPath = (p: string) => p.replace(/:(\w+)/g, '{$1}');

function parameters(r: RegisteredRoute): Json[] {
  const meta = r.spec.meta ?? r.spec.input;
  const out: Json[] = [];
  const pathParams = [...r.path.matchAll(/:(\w+)/g)].map((m) => m[1] as string);
  const ps = toSchema(meta?.params, 'input') as { properties?: Record<string, Json> } | null;
  for (const name of pathParams)
    out.push({ name, in: 'path', required: true, schema: ps?.properties?.[name] ?? { type: 'string' } });
  const qs = toSchema(meta?.query, 'input') as { properties?: Record<string, Json>; required?: string[] } | null;
  for (const [name, schema] of Object.entries(qs?.properties ?? {}))
    out.push({ name, in: 'query', required: qs?.required?.includes(name) ?? false, schema });
  if (r.spec.meta?.idempotent)
    out.push({
      name: 'Idempotency-Key',
      in: 'header',
      required: true,
      schema: { type: 'string', minLength: 8, maxLength: 128 },
    });
  return out;
}

export function buildOpenApi(
  routes: RegisteredRoute[],
  actions: Record<string, { phi?: string }>,
  version: string,
): Json {
  const paths: Record<string, Record<string, Json>> = {};
  const sorted = [...routes].sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
  for (const r of sorted) {
    const meta = r.spec.meta;
    const input = meta ?? r.spec.input;
    const method = r.method.toLowerCase();
    const body = toSchema(input?.body, 'input');
    const response = toSchema(meta?.response, 'output');
    const status = String(meta?.status ?? (r.method === 'POST' ? 201 : 200));
    const ok: Json = meta?.raw
      ? { description: 'File or stream' }
      : {
          description: 'Success',
          content: {
            'application/json': {
              schema: response
                ? {
                    type: 'object',
                    required: ['success', 'data'],
                    properties: {
                      success: { const: true },
                      data: meta?.paginated ? { type: 'array', items: (response as Json).items ?? {} } : response,
                      ...(meta?.paginated && {
                        meta: { type: 'object', properties: { nextCursor: { type: ['string', 'null'] } } },
                      }),
                    },
                  }
                : {},
            },
          },
        };
    const op: Json = {
      operationId: `${method}_${r.path.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '')}`,
      summary: input?.summary ?? `${r.method} ${r.path}`,
      tags: meta?.tags?.length
        ? meta.tags
        : [r.path.split('/').filter(Boolean)[r.path.startsWith('/api/v1') ? 2 : 1] ?? 'root'],
      'x-policy':
        r.spec.public !== undefined
          ? { public: r.spec.public }
          : r.spec.selfGuarded !== undefined
            ? { sessionGuard: r.spec.selfGuarded }
            : {
                action: r.spec.action,
                resource: r.spec.resource ?? 'none',
                ...(r.spec.action && actions[r.spec.action]?.phi && { phi: actions[r.spec.action]?.phi }),
                ...(r.spec.stepUp && { stepUp: true }),
              },
      'x-validated': !!input,
      ...(meta?.rateLimit && { 'x-rate-limit-tier': meta.rateLimit }),
      ...(r.spec.public === undefined && { security: [{ session: [] }] }),
      parameters: parameters(r),
      ...(body && {
        requestBody: {
          required: true,
          content: meta?.upload
            ? {
                'multipart/form-data': {
                  schema: {
                    type: 'object',
                    properties: {
                      ...((body as Json).properties as Json),
                      [meta.upload.field]: { type: 'string', format: 'binary' },
                    },
                  },
                },
              }
            : { 'application/json': { schema: body } },
        },
      }),
      responses: {
        [status]: ok,
        default: {
          description: 'Error',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
        },
      },
    };
    (paths[toOpenApiPath(r.path)] ??= {})[method] = op;
  }
  return {
    openapi: '3.1.0',
    info: {
      title: 'MediVault API',
      version,
      description:
        'Generated from the route registry. Research prototype (TRL-4); not certified for clinical use. Errors use the envelope in components.schemas.Error.',
    },
    servers: [{ url: '/' }],
    components: {
      securitySchemes: {
        session: {
          type: 'apiKey',
          in: 'cookie',
          name: '__Host-mv_sid',
          description: 'Server session; unsafe methods also need X-CSRF-Token',
        },
      },
      schemas: { Error: ErrorEnvelope },
    },
    paths,
  };
}
