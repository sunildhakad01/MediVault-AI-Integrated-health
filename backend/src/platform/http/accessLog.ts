// One log line per request (brief Phase 12.1): method, the route template, status, duration,
// request id and the actor's role — never the URL as sent (it carries patient ids and query
// strings), never a header or a body. Replaces Morgan.
import type { NextFunction, Request, Response } from 'express';
import { logger } from '../log/logger.ts';
import { httpDuration, httpRequests } from '../metrics.ts';

// A path segment that is an identifier rather than part of the route.
const ID_SEGMENT =
  /^(c[a-z0-9]{24}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{24,64}|\d+|MV-[A-Z0-9-]+|[A-Za-z0-9_-]{20,})$/i;

const matchedPath = (req: Request) => {
  const p = (req as Request & { route?: { path?: unknown } }).route?.path;
  return typeof p === 'string' ? p : null;
};

/**
 * Records the full route template on the response while the request is being handled: once a
 * handler passes an error to next(), Express restores req.baseUrl, and the logged template
 * would lose its prefix (`/` instead of `/api/v1/hospitals/`). Called by the policy wrapper and
 * the route builder.
 */
export function recordRoute(req: Request, res: Response) {
  const p = matchedPath(req);
  if (p !== null) res.locals.mvRoute = `${req.baseUrl ?? ''}${p}` || '/';
}

/**
 * The route a request matched, as its template (`/api/v1/patients/:patientId`). Before routing
 * (or with no matching route) the path is used with identifier-looking segments replaced.
 */
export function routeOf(req: Request, res?: Response): string {
  const recorded = res?.locals?.mvRoute;
  if (typeof recorded === 'string') return recorded;
  const matched = matchedPath(req);
  if (matched !== null) return `${req.baseUrl ?? ''}${matched}` || '/';
  const path = (req.originalUrl ?? req.url ?? '/').split('?')[0] ?? '/';
  return path
    .split('/')
    .map((seg) => (seg && ID_SEGMENT.test(seg) ? ':id' : seg))
    .join('/');
}

export function accessLog(req: Request, res: Response, next: NextFunction) {
  const started = process.hrtime.bigint();
  res.on('finish', () => {
    // Probes are frequent and say nothing about users.
    if (req.path === '/health/live' || req.path === '/health/ready') return;
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    const actor = (req as Request & { actor?: { role?: string } }).actor;
    const line = {
      requestId: req.id,
      method: req.method,
      route: routeOf(req, res),
      status: res.statusCode,
      ms: Math.round(ms * 10) / 10,
      ...(actor?.role && { role: actor.role }),
    };
    if (res.statusCode >= 500) logger.error('request', line);
    else if (res.statusCode >= 400) logger.warn('request', line);
    else logger.info('request', line);
    // Metrics label only matched routes: probes of random paths would otherwise add a label each.
    const route = typeof res.locals.mvRoute === 'string' || matchedPath(req) !== null ? line.route : 'unmatched';
    httpRequests.inc({ method: req.method, route, status: String(res.statusCode) });
    httpDuration.observe({ method: req.method, route }, ms / 1000);
  });
  next();
}
