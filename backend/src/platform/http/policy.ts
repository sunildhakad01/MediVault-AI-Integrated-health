// Declarative route policies (brief §6 Phase 4.2). Every route is declared as
//   router.get('/path', policy({ action, resource }), handler)
// on a guardedRouter; defining a route without a policy throws, and the app
// refuses to boot if any mounted route lacks one (assertEveryRoutePoliced).
// Public routes must say why. The pipeline per request:
//   authenticate → step-up → actor → resource → authorize → audit DENY | run the
//   handlers inside ONE RLS-scoped transaction → audit ALLOW in that transaction
//   → commit → only then send the response.
import express, { type NextFunction, type Request, type RequestHandler, type Response, type Router } from 'express';
import type { ZodType } from 'zod';
import type { AuditAction, PrismaClient } from '@prisma/client';
import prismaProxy from '../../config/prisma.js';
import { authenticator } from '../auth/http.ts';
import { hasRecentStepUp } from '../auth/sessions.ts';
import { ACTIONS, type Action } from '../authz/actions.ts';
import {
  authorize,
  loadActor,
  resolveResource,
  type ActorContext,
  type Decision,
  type Resource,
  type ResourceKind,
} from '../authz/engine.ts';
import { recordAccess } from '../audit/access.ts';
import { recordAdmin } from '../audit/admin.ts';
import type { DbContext } from '../db/rls.ts';
import { runInTx } from '../db/requestTx.ts';
import { sendError, uuidv7 } from './errors.ts';
import { authzDenials, consentDenials } from '../metrics.ts';
import { recordRoute } from './accessLog.ts';

// The client without the request-transaction proxy (the policy layer opens the transaction).
const db = (prismaProxy as unknown as { $unscoped: PrismaClient }).$unscoped;
type ContextClient = PrismaClient & {
  $withContext<T>(ctx: DbContext, fn: (tx: unknown) => Promise<T>, opts?: { timeoutMs?: number }): Promise<T>;
};

export interface PolicySpec {
  /** What the route does (platform/authz/actions.ts). Required unless `public`. */
  action?: Action;
  /**
   * Where the target comes from, e.g. ['appointment', 'params.id']; 'self' / 'none' for
   * collections; 'tenant' = the actor's active hospital (full tenant checks, 409 when none).
   */
  resource?: [ResourceKind, string] | 'self' | 'none' | 'tenant';
  /** Anonymous access, with the reason (listed in docs/generated/endpoints.md). */
  public?: string;
  /**
   * The route's own handler chain authenticates and authorizes (the auth module's
   * stage-aware guard, e.g. MFA-pending sessions). Treated as authenticated in the
   * registry; runs without a request transaction. Requires a reason.
   */
  selfGuarded?: string;
  /** Fresh re-authentication required (§3.3). */
  stepUp?: boolean;
  /** Audit action override (default: READ for GET, CREATE for POST, UPDATE otherwise). */
  audit?: AuditAction;
  /** false for routes that stream or manage their own transaction (auth flow, file downloads). */
  tx?: boolean;
  /** Set by the route builder (platform/http/route.ts): schemas and options for OpenAPI. */
  meta?: RouteMeta;
  /**
   * Strict input schemas for a route written without the builder (the auth flow, which
   * writes its own responses and must keep failure counters outside a rolled-back
   * transaction). Checked just before the final handler, after any guard in the chain;
   * a part without a schema must be empty. The parsed body replaces req.body.
   */
  input?: InputSchemas;
}

export interface InputSchemas {
  summary: string;
  params?: ZodType;
  query?: ZodType;
  body?: ZodType;
}

export interface RouteMeta {
  summary: string;
  tags: string[];
  params?: unknown;
  query?: unknown;
  body?: unknown;
  response: unknown;
  status: number;
  idempotent: boolean;
  paginated: boolean;
  rateLimit?: string;
  upload?: { field: string; maxBytes: number };
  raw: boolean;
}

function inputValidator(input: InputSchemas): RequestHandler {
  const parts = [
    ['path parameters', input.params, (req: Request) => req.params],
    ['query', input.query, (req: Request) => req.query],
    ['body', input.body, (req: Request) => req.body],
  ] as const;
  return (req, res, next) => {
    for (const [where, schema, read] of parts) {
      const value: unknown = read(req);
      if (!schema) {
        const empty =
          value === undefined ||
          value === null ||
          (typeof value === 'object' && Object.keys(value as object).length === 0);
        if (!empty) return sendError(res, 400, 'VALIDATION_FAILED', `This endpoint takes no ${where}`);
        continue;
      }
      const r = schema.safeParse(value);
      if (!r.success) {
        const details = r.error.issues.slice(0, 20).map((i) => ({ path: i.path.join('.'), message: i.message }));
        return sendError(res, 400, 'VALIDATION_FAILED', r.error.issues[0]?.message ?? `Invalid ${where}`, details);
      }
      if (where === 'body') req.body = r.data;
    }
    return next();
  };
}

const POLICY = Symbol('mv.policy');
const POLICED = Symbol('mv.policed');

type Marker = RequestHandler & { [POLICY]: PolicySpec };

export function policy(spec: PolicySpec): RequestHandler {
  if (!spec.public && !spec.selfGuarded && !spec.action)
    throw new Error('policy: action is required for non-public routes');
  if (spec.public !== undefined && spec.public.trim().length < 10)
    throw new Error('policy: public routes need a justification');
  if (spec.selfGuarded !== undefined && spec.selfGuarded.trim().length < 10)
    throw new Error('policy: selfGuarded routes need a reason');
  if (spec.action && !Object.hasOwn(ACTIONS, spec.action)) throw new Error(`policy: unknown action ${spec.action}`);
  const marker = ((_req: Request, _res: Response, next: NextFunction) => next()) as Marker;
  marker[POLICY] = spec;
  return marker;
}

// ── registry ─────────────────────────────────────────────────────────────────

export interface RegisteredRoute {
  method: string;
  path: string;
  file: string;
  spec: PolicySpec;
}

const routers = new Map<
  Router,
  { file: string; routes: Array<{ method: string; path: string; spec: PolicySpec }>; prefix: string | null }
>();

/** All mounted routes with their policies (adversarial suite, generated docs). */
export function registeredRoutes(): RegisteredRoute[] {
  const out: RegisteredRoute[] = [];
  for (const { file, routes, prefix } of routers.values()) {
    if (prefix === null) continue;
    for (const r of routes)
      out.push({
        method: r.method,
        path: (prefix + (r.path === '/' ? '' : r.path)).replace(/\/+$/, '') || '/',
        file,
        spec: r.spec,
      });
  }
  return out;
}

const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;

/** An Express router whose routes must start with a policy(...) handler. */
export function guardedRouter(file: string): Router {
  const router = express.Router();
  const entry = {
    file,
    routes: [] as Array<{ method: string; path: string; spec: PolicySpec }>,
    prefix: null as string | null,
  };
  routers.set(router, entry);
  for (const method of METHODS) {
    const original = router[method].bind(router) as (path: string, ...h: RequestHandler[]) => Router;
    (router as unknown as Record<string, unknown>)[method] = (path: string, ...handlers: RequestHandler[]) => {
      const first = handlers[0] as Partial<Marker> | undefined;
      const spec = first?.[POLICY];
      if (!spec) throw new Error(`${file}: ${method.toUpperCase()} ${path} has no policy(...)`);
      entry.routes.push({ method: method.toUpperCase(), path, spec });
      const chain = handlers.slice(1);
      // Input checks run after any guard in the chain (anonymous → 401 before 400).
      if (spec.input) chain.splice(chain.length - 1, 0, inputValidator(spec.input));
      return original(path, policed(spec, method.toUpperCase(), chain));
    };
  }
  (router as unknown as Record<string, unknown>).use = () => {
    throw new Error(`${file}: router.use is not allowed on a guarded router — declare guards in each policy`);
  };
  return router;
}

/** app.use(prefix, router) that also records the prefix for the registry. */
export function mount(app: express.Express, prefix: string, router: Router): void {
  const entry = routers.get(router);
  if (!entry) throw new Error(`mount ${prefix}: not a guarded router`);
  entry.prefix = prefix;
  app.use(prefix, router);
}

/** Number of routes actually mounted in the Express app (per method). */
export function mountedRouteCount(app: express.Express): number {
  let n = 0;
  const walk = (stack: unknown[]) => {
    for (const layer of stack as Array<{
      route?: { methods: Record<string, boolean> };
      handle?: { stack?: unknown[] };
    }>) {
      if (layer.route) n += Object.keys(layer.route.methods).filter((m) => m !== '_all').length;
      else if (layer.handle?.stack) walk(layer.handle.stack);
    }
  };
  walk((app as unknown as { router?: { stack: unknown[] } }).router?.stack ?? []);
  return n;
}

/** Boot assertion: every route reachable in the app is policed. */
export function assertEveryRoutePoliced(app: express.Express): void {
  const offenders: string[] = [];
  const walk = (stack: unknown[], where: string) => {
    for (const layer of stack as Array<{
      route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: unknown }> };
      handle?: { stack?: unknown[] };
      name?: string;
    }>) {
      if (layer.route) {
        const ok = layer.route.stack.every((l) => !!(l.handle as Record<symbol, unknown>)[POLICED]);
        if (!ok)
          offenders.push(`${Object.keys(layer.route.methods).join(',').toUpperCase()} ${where}${layer.route.path}`);
      } else if (layer.handle?.stack) {
        walk(layer.handle.stack, `${where}…`);
      }
    }
  };
  const root = (app as unknown as { router?: { stack: unknown[] } }).router;
  walk(root?.stack ?? [], '');
  if (offenders.length) throw new Error(`Refusing to start: routes without a policy:\n  ${offenders.join('\n  ')}`);
}

// ── per-request pipeline ─────────────────────────────────────────────────────

declare module 'express-serve-static-core' {
  interface Request {
    id?: string;
    policyActor?: ActorContext | null;
    authz?: { resource: Resource; decision: Extract<Decision, { allow: true }> };
    /** Set when the handler wrote its own admin-audit row. */
    adminAudited?: boolean;
    /** Set by the route builder when the handler failed: nothing it wrote is kept. */
    mvRollback?: boolean;
  }
}

// Administrative actions: every successful change is recorded in admin_audit.
const ADMIN_ACTIONS = new Set<string>([
  'platform.tenants',
  'platform.registries',
  'platform.admins',
  'staff.manage',
  'clinician.manage',
  'clinician.verify',
  'hospital.write',
]);

const authenticate = authenticator(db)();

// `code` is repeated at the top level for screens written before the Phase 5 envelope.
const deny = (res: Response, status: number, code: string, message: string) => {
  // Refusals by the policy engine (not validation or "not found"), for the denial-spike alert.
  if (status === 401 || status === 403) authzDenials.inc({ code });
  if (code === 'CONSENT_REQUIRED') consentDenials.inc();
  return sendError(res, status, code, message);
};

function pick(req: Request, from: string): string | null {
  const [where, key] = from.split('.') as [string, string];
  const source = where === 'params' ? req.params : where === 'query' ? req.query : where === 'body' ? req.body : null;
  const v = source ? (source as Record<string, unknown>)[key] : undefined;
  return typeof v === 'string' && v.length ? v : null;
}

function auditActionFor(method: string, spec: PolicySpec): AuditAction {
  if (spec.audit) return spec.audit;
  if (method === 'GET') return 'READ';
  if (method === 'POST') return 'CREATE';
  return 'UPDATE';
}

interface Captured {
  done: boolean;
  json?: unknown;
  body?: unknown;
  ended?: boolean;
}

/** Runs a mini middleware chain, holding the response until the caller flushes it. */
function runChain(handlers: RequestHandler[], req: Request, res: Response): Promise<Captured> {
  const captured: Captured = { done: false };
  const original = { json: res.json, send: res.send, end: res.end };
  return new Promise<Captured>((resolve, reject) => {
    let settled = false;
    let pending = 0;
    const finish = () => {
      if (!settled && captured.done && pending === 0) {
        settled = true;
        Object.assign(res, original);
        resolve(captured);
      }
    };
    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      Object.assign(res, original);
      reject(err);
    };
    res.json = function json(obj: unknown) {
      captured.json = obj;
      captured.done = true;
      queueMicrotask(finish);
      return this;
    };
    res.send = function send(body?: unknown) {
      captured.body = body;
      captured.done = true;
      queueMicrotask(finish);
      return this;
    };
    res.end = function end(this: Response, ...args: unknown[]) {
      if (args.length && args[0] !== undefined && typeof args[0] !== 'function') captured.body = args[0];
      captured.ended = true;
      captured.done = true;
      queueMicrotask(finish);
      return this;
    } as Response['end'];
    let i = 0;
    const next = (err?: unknown) => {
      if (settled) return;
      if (err) return fail(err);
      const h = handlers[i++];
      if (!h) return fail(Object.assign(new Error('no handler responded'), { status: 404 }));
      pending++;
      let result: unknown;
      try {
        result = h(req, res, next);
      } catch (e) {
        return fail(e);
      }
      Promise.resolve(result).then(
        () => {
          pending--;
          if (captured.done) finish();
          else if (pending === 0 && !settled) {
            // Every handler in the chain has settled without responding (or calling next).
            setTimeout(
              () =>
                captured.done ? finish() : pending === 0 && fail(new Error('handler finished without a response')),
              0,
            );
          }
        },
        (e) => {
          pending--;
          fail(e);
        },
      );
    };
    next();
  });
}

function flush(res: Response, c: Captured) {
  if (c.json !== undefined) res.json(c.json);
  else if (c.ended) res.end(c.body as string | undefined);
  else res.send(c.body);
}

class Rollback extends Error {
  readonly captured: Captured;
  constructor(captured: Captured) {
    super('rollback');
    this.captured = captured;
  }
}

const resultCount = (c: Captured): number | null => {
  const data = (c.json as { data?: unknown } | undefined)?.data;
  if (Array.isArray(data)) return data.length;
  if (Array.isArray(c.json)) return c.json.length;
  return null;
};

async function runTransactional(
  ctx: DbContext,
  req: Request,
  res: Response,
  handlers: RequestHandler[],
  afterHandlers?: (tx: PrismaClient, c: Captured) => Promise<void>,
) {
  try {
    const captured = await (db as ContextClient).$withContext(
      ctx,
      (tx) =>
        runInTx(tx as never, async () => {
          const c = await runChain(handlers, req, res);
          // A failed builder route rolls back (and its transaction may be aborted by the DB error):
          // there is no access or change to audit as ALLOW.
          if (afterHandlers && !req.mvRollback) await afterHandlers(tx as PrismaClient, c);
          // A server error or a failed builder route: keep nothing it wrote.
          if (res.statusCode >= 500 || req.mvRollback) throw new Rollback(c);
          return c;
        }),
      { timeoutMs: 20_000 },
    );
    flush(res, captured);
  } catch (err) {
    if (err instanceof Rollback) return flush(res, err.captured);
    throw err;
  }
}

function policed(spec: PolicySpec, method: string, handlers: RequestHandler[]): RequestHandler {
  const run: RequestHandler = async (req, res, next) => {
    try {
      req.id ??= uuidv7();
      res.setHeader('X-Request-Id', req.id);
      // The full route template, recorded while the router's prefix is still known: an error
      // passed to next() restores req.baseUrl before the response is logged (accessLog.ts).
      recordRoute(req, res);

      if (spec.selfGuarded !== undefined) {
        req.policyActor = null;
        const c = await runChain(handlers, req, res);
        return flush(res, c);
      }

      if (spec.public !== undefined) {
        req.policyActor = null;
        if (spec.tx === false) {
          const c = await runChain(handlers, req, res);
          return flush(res, c);
        }
        return await runTransactional({}, req, res, handlers);
      }

      // authenticate (the shared session guard)
      let authed = false;
      await new Promise<void>((resolve, reject) => {
        const r = authenticate(req, res, (err?: unknown) => (err ? reject(err) : ((authed = true), resolve())));
        Promise.resolve(r).then(() => resolve(), reject);
      });
      if (!authed || !req.actor) return undefined;

      if (spec.stepUp && !hasRecentStepUp(req.actor.session)) {
        return deny(res, 403, 'STEP_UP_REQUIRED', 'Confirm your identity to continue');
      }

      const actor = await loadActor(db, {
        userId: req.actor.userId,
        role: req.actor.role,
        sessionId: req.actor.sessionId,
        activeHospitalId: req.actor.activeHospitalId,
        stepUpFresh: hasRecentStepUp(req.actor.session),
      });
      req.policyActor = actor;

      const action = spec.action as Action;
      const def = ACTIONS[action] as { phi?: string; audit?: boolean };
      const [kind, from]: readonly [ResourceKind, string] =
        spec.resource === undefined || spec.resource === 'none'
          ? (['none', ''] as const)
          : spec.resource === 'self'
            ? (['self', ''] as const)
            : spec.resource === 'tenant'
              ? (['hospital', 'actor.activeHospitalId'] as const)
              : spec.resource;
      const id = from === 'actor.activeHospitalId' ? actor.activeHospitalId : from ? pick(req, from) : null;
      if (from === 'actor.activeHospitalId' && !id) {
        // The role check still comes first: a role without the grant gets 403, not 409.
        const roleCheck = await authorize(
          db,
          actor,
          spec.action as Action,
          (await resolveResource(db, 'none', null, actor)) as Resource,
        );
        if (!roleCheck.allow) return deny(res, roleCheck.status, roleCheck.code, roleCheck.message);
        return deny(res, 409, 'HOSPITAL_NOT_SELECTED', 'Select your hospital first');
      }
      if (from && !id && from !== 'actor.activeHospitalId')
        return deny(res, 400, 'VALIDATION_FAILED', `${from.split('.')[1]} is required`);
      const resource = await resolveResource(db, kind, id, actor);
      if (!resource) return deny(res, 404, 'NOT_FOUND', 'Not found');

      const decision = await authorize(db, actor, action, resource);
      const audited = !!(def.phi || def.audit);
      const auditBase = {
        requestId: req.id ?? null,
        actor,
        patientId: resource.patientId,
        resourceType: kind === 'none' || kind === 'self' ? (action.split('.')[0] ?? action) : kind,
        resourceId: resource.id,
        ip: req.ip ?? null,
        userAgent: req.get('user-agent') ?? null,
      };

      if (!decision.allow) {
        if (audited || resource.patientId) {
          await recordAccess(db, {
            ...auditBase,
            action: 'DENIED',
            purpose: null,
            basis: decision.basis,
            consentGrantId: null,
            breakGlassId: null,
            decision: 'DENY',
            denyReason: `${decision.code}: ${action}`,
          });
        }
        return deny(res, decision.status, decision.code, decision.message);
      }
      req.authz = { resource, decision };

      if (spec.tx === false) {
        const c = await runChain(handlers, req, res);
        return flush(res, c);
      }
      return await runTransactional(decision.context, req, res, handlers, async (tx, c) => {
        if (ADMIN_ACTIONS.has(action) && method !== 'GET' && res.statusCode < 400 && !req.adminAudited) {
          const data = (c.json as { data?: unknown } | undefined)?.data;
          await recordAdmin(
            tx,
            {
              userId: actor.userId,
              role: actor.role,
              activeHospitalId: actor.activeHospitalId,
              ip: req.ip ?? null,
              userAgent: req.get('user-agent') ?? null,
              requestId: req.id ?? null,
            },
            {
              action: `${action}:${method} ${req.baseUrl}${req.route?.path ?? ''}`,
              targetType: kind === 'none' || kind === 'self' ? action : kind,
              targetId: resource.id ?? (data as { id?: string } | undefined)?.id ?? null,
              after: { request: req.body, result: data },
            },
          );
        }
        if (!audited) return;
        await recordAccess(tx, {
          ...auditBase,
          action: auditActionFor(method, spec),
          purpose: decision.purpose,
          basis: decision.basis,
          consentGrantId: decision.consentGrantId,
          breakGlassId: decision.breakGlassId,
          decision: 'ALLOW',
          resultCount: resultCount(c),
          resourceId: resource.id ?? (c.json as { data?: { id?: string } } | undefined)?.data?.id ?? null,
        });
      });
    } catch (err) {
      return next(err);
    }
  };
  (run as unknown as Record<symbol, unknown>)[POLICED] = spec;
  return run;
}

/** The policy-loaded actor; only valid behind a non-public policy. */
export function policyActorOf(req: Request): ActorContext {
  if (!req.policyActor) throw new Error('route is not behind an authenticated policy');
  return req.policyActor;
}

/** For app-level routes outside a router (health checks). */
export function policedHandler(spec: PolicySpec, handler: RequestHandler): RequestHandler {
  if (!spec.public) throw new Error('policedHandler: only for public app-level routes');
  return policed(spec, 'GET', [handler]);
}
