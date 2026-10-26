// Route builder (brief §6 Phase 5.1–5.8). A route is declared once with its
// policy, strict input schemas, output schema, idempotency, pagination and rate
// tier; the builder enforces all of it and feeds the registry used for OpenAPI.
//
//   route(router, {
//     method: 'GET', path: '/:id', summary: 'Read a prescription',
//     action: 'prescription.read', resource: ['prescription', 'params.id'],
//     params: z.strictObject({ id: Id }), response: PrescriptionOut,
//     handler: async ({ params, db }) => db.prescription.findUniqueOrThrow(...),
//   });
import { createHash } from 'node:crypto';
import type { Request, RequestHandler, Response, Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import type { AuditAction, PrismaClient } from '@prisma/client';
import prismaProxy from '../../config/prisma.js';
import { errorFields, logger } from '../log/logger.ts';
import type { Action } from '../authz/actions.ts';
import type { ActorContext, Decision, Resource, ResourceKind } from '../authz/engine.ts';
import { canonicalJSON } from '../audit/chain.ts';
import { AppError, badRequest, conflict, toAppError, sendError } from './errors.ts';
import { policy, type PolicySpec } from './policy.ts';
import { limiter, type Tier } from './rateLimit.ts';

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
type AnyObject = z.ZodObject<z.ZodRawShape>;

export interface PageInput {
  take: number;
  cursor: string | null;
}

export interface Ctx<P, Q, B> {
  req: Request;
  res: Response;
  params: P;
  query: Q;
  body: B;
  /** The actor loaded by the policy layer (null on public routes). */
  actor: ActorContext | null;
  resource: Resource | null;
  decision: Extract<Decision, { allow: true }> | null;
  /** The shared client: inside the request's RLS transaction. */
  db: PrismaClient;
  requestId: string;
  file: Express.Multer.File | null;
  page: PageInput;
}

export interface RouteSpec<P extends AnyObject, Q extends AnyObject, B extends z.ZodType, R extends z.ZodType> {
  method: Method;
  path: string;
  summary: string;
  tags?: string[];
  action?: Action;
  resource?: [ResourceKind, string] | 'self' | 'none' | 'tenant';
  public?: string;
  stepUp?: boolean;
  params?: P;
  query?: Q;
  body?: B;
  response: R;
  /** HTTP status on success (default 200; 201 for POST). */
  status?: number;
  /** Unsafe write that must carry an Idempotency-Key header (§3.5). */
  idempotent?: boolean;
  /** Cursor pagination: adds ?cursor & ?limit (≤ 100, default 25); handler returns page(). */
  paginated?: boolean;
  rateLimit?: Tier;
  /** multipart upload: one file field. */
  upload?: { field: string; maxBytes: number };
  /** Response is a file / stream the handler writes itself (no JSON envelope, no output schema). */
  raw?: boolean;
  /** Access-audit action override (e.g. DOWNLOAD for file streams). */
  audit?: AuditAction;
  /**
   * false: no request transaction. For handlers that wait on a slow outside call (the AI
   * service) and must not hold a pooled connection meanwhile; they open their own short
   * `$withContext` transactions and write their own audit rows.
   */
  tx?: false;
  handler: (ctx: Ctx<z.infer<P>, z.infer<Q>, z.infer<B>>) => Promise<unknown>;
}

const db = prismaProxy as unknown as PrismaClient;

/** A paginated result: items plus the cursor of the next page. */
export class Page<T> {
  readonly items: T[];
  readonly nextCursor: string | null;
  constructor(items: T[], nextCursor: string | null) {
    this.items = items;
    this.nextCursor = nextCursor;
  }
}

/** Build a page from `take + 1` rows fetched in order (the extra row signals more). */
export function page<T extends { id: string }>(rows: T[], take: number): Page<T> {
  const items = rows.slice(0, take);
  return new Page(items, rows.length > take ? (items[items.length - 1]?.id ?? null) : null);
}

/** Prisma cursor arguments for a page. */
export const cursorArgs = (p: PageInput) => ({
  take: p.take + 1,
  ...(p.cursor ? { cursor: { id: p.cursor }, skip: 1 } : {}),
});

const PageQuery = z.object({
  cursor: z.string().min(1).max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

function issues(err: z.ZodError) {
  return err.issues.slice(0, 20).map((i) => ({ path: i.path.join('.'), message: i.message }));
}

function parseOrThrow<T extends z.ZodType>(schema: T | undefined, value: unknown, where: string): z.infer<T> {
  if (!schema) {
    const empty =
      value === undefined || value === null || (typeof value === 'object' && Object.keys(value as object).length === 0);
    if (!empty) throw badRequest(`This endpoint takes no ${where}`);
    return {} as z.infer<T>;
  }
  const r = schema.safeParse(value);
  if (!r.success) throw badRequest(`Invalid ${where}: ${r.error.issues[0]?.message ?? 'invalid'}`, issues(r.error));
  return r.data;
}

const IDEMPOTENCY_KEY = /^[A-Za-z0-9_.:-]{8,128}$/;

async function idempotencyBegin(
  req: Request,
  routeKey: string,
): Promise<{ replay?: { status: number; body: unknown }; key?: string }> {
  const key = req.get('idempotency-key');
  if (!key || !IDEMPOTENCY_KEY.test(key))
    throw badRequest('An Idempotency-Key header (8–128 characters) is required for this request');
  const actor = req.actor?.userId;
  if (!actor) throw new AppError(401, 'UNAUTHENTICATED', 'Sign in required');
  const requestHash = createHash('sha256')
    .update(canonicalJSON({ m: req.method, p: req.originalUrl.split('?')[0], b: req.body ?? null }))
    .digest('hex');
  // Blocks behind a concurrent transaction holding the same key until it commits.
  const inserted = await db.$queryRaw<Array<{ id: string }>>`
    INSERT INTO idempotency_keys ("actorUserId", route, key, "requestHash", "expiresAt")
    VALUES (${actor}, ${routeKey}, ${key}, ${requestHash}, now() + interval '24 hours')
    ON CONFLICT ("actorUserId", route, key) DO NOTHING RETURNING id`;
  if (inserted.length) return { key };
  const existing = await db.idempotencyKey.findUnique({
    where: { actorUserId_route_key: { actorUserId: actor, route: routeKey, key } },
  });
  if (!existing) throw conflict('IDEMPOTENCY_RETRY', 'Please retry the request');
  if (existing.requestHash !== requestHash)
    throw new AppError(422, 'IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was used for a different request');
  if (existing.responseStatus === null)
    throw conflict('IDEMPOTENCY_IN_PROGRESS', 'The same request is still being processed');
  return { replay: { status: existing.responseStatus, body: existing.responseBody } };
}

async function idempotencyEnd(req: Request, routeKey: string, key: string, status: number, body: unknown) {
  await db.idempotencyKey.update({
    where: { actorUserId_route_key: { actorUserId: req.actor?.userId as string, route: routeKey, key } },
    data: { responseStatus: status, responseBody: body as object },
  });
}

export function route<P extends AnyObject, Q extends AnyObject, B extends z.ZodType, R extends z.ZodType>(
  router: Router,
  spec: RouteSpec<P, Q, B, R>,
): void {
  const status = spec.status ?? (spec.method === 'POST' ? 201 : 200);
  const query = spec.paginated ? (spec.query ? spec.query.extend(PageQuery.shape) : PageQuery) : spec.query;
  const pol: PolicySpec = {
    ...(spec.action && { action: spec.action }),
    ...(spec.resource && { resource: spec.resource }),
    ...(spec.public !== undefined && { public: spec.public }),
    ...(spec.stepUp && { stepUp: true }),
    ...(spec.audit && { audit: spec.audit }),
    ...(spec.tx === false && { tx: false }),
    meta: {
      summary: spec.summary,
      tags: spec.tags ?? [],
      params: spec.params,
      query,
      body: spec.body,
      response: spec.response,
      status,
      idempotent: !!spec.idempotent,
      paginated: !!spec.paginated,
      rateLimit: spec.rateLimit,
      upload: spec.upload,
      raw: !!spec.raw,
    },
  };

  const chain: RequestHandler[] = [];
  if (spec.rateLimit) chain.push(limiter(spec.rateLimit) as RequestHandler);
  if (spec.upload) {
    const m = multer({ storage: multer.memoryStorage(), limits: { fileSize: spec.upload.maxBytes, files: 1 } });
    chain.push(m.single(spec.upload.field));
  }

  const adapter = async (req: Request, res: Response) => {
    const routeKey = `${spec.method} ${req.baseUrl}${spec.path}`;
    res.locals.mvRoute = `${req.baseUrl}${spec.path}` || '/';
    try {
      const params = parseOrThrow(spec.params, req.params, 'path parameters');
      const q = parseOrThrow(query, req.query, 'query') as Record<string, unknown>;
      const body = spec.method === 'GET' ? ({} as z.infer<B>) : parseOrThrow(spec.body, req.body, 'body');

      let idem: { key?: string } = {};
      if (spec.idempotent) {
        const begin = await idempotencyBegin(req, routeKey);
        if (begin.replay) {
          // A replay is not a new action: no second admin-audit row.
          req.adminAudited = true;
          res.setHeader('Idempotent-Replayed', 'true');
          return res.status(begin.replay.status).json(begin.replay.body);
        }
        idem = begin;
      }

      const out = await spec.handler({
        req,
        res,
        params,
        query: q as z.infer<Q>,
        body,
        actor: req.policyActor ?? null,
        resource: req.authz?.resource ?? null,
        decision: req.authz?.decision ?? null,
        db,
        requestId: req.id ?? '',
        file: (req as Request & { file?: Express.Multer.File }).file ?? null,
        page: { take: Number(q.limit ?? 25), cursor: (q.cursor as string | undefined) ?? null },
      });
      if (spec.raw) return undefined;

      const data = out instanceof Page ? out.items : out;
      const parsed = spec.response.safeParse(data);
      if (!parsed.success) {
        logger.error(`output schema mismatch on ${routeKey}: ${JSON.stringify(issues(parsed.error))}`);
        throw new AppError(500, 'INTERNAL', 'Something went wrong. Please try again.');
      }
      const envelope = {
        success: true,
        data: parsed.data,
        ...(out instanceof Page && { meta: { nextCursor: out.nextCursor } }),
      };
      if (idem.key) await idempotencyEnd(req, routeKey, idem.key, status, envelope);
      return res.status(status).json(envelope);
    } catch (err) {
      req.mvRollback = true;
      const e = toAppError(err);
      // Deliberate 5xx answers (AppError, e.g. 503 PAYMENTS_UNAVAILABLE) are expected; only surprises get a stack.
      if (e.status >= 500 && !(err instanceof AppError))
        logger.error('unhandled error', {
          requestId: req.id,
          method: req.method,
          route: routeKey,
          err: errorFields(err),
        });
      return sendError(res, e.status, e.code, e.message, e.details);
    }
  };

  const register = (router as unknown as Record<string, (path: string, ...h: RequestHandler[]) => void>)[
    spec.method.toLowerCase()
  ];
  if (!register) throw new Error(`route: unsupported method ${spec.method}`);
  register.call(router, spec.path, policy(pol), ...chain, adapter as RequestHandler);
}

// ── shared schema pieces ─────────────────────────────────────────────────────

/** Opaque ids (cuid, uuid, MV- ids, legacy ids). */
export const Id = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[A-Za-z0-9_.:-]+$/, 'invalid id');
export const DateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'use YYYY-MM-DD');
export const HHMM = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'use HH:MM');
export const Phone = z.string().regex(/^\+91[2-9]\d{9}$/, 'use +91XXXXXXXXXX');
export const Rupees = z.coerce.number().min(0).max(10_000_000);
export const Text = (max: number) => z.string().trim().max(max);
export const Iso = z.union([z.date(), z.string()]).transform((v) => (v instanceof Date ? v.toISOString() : v));
export const IsoOpt = Iso.nullable().optional();
/** JSON value stored in a JSONB column (validated elsewhere when it matters). */
export const Json = z.unknown();
