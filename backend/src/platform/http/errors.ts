// Error envelope (brief §6 Phase 5.4):
//   { success: false, error: { code, message, requestId, details? }, code, message }
// Stable machine codes; no stack traces or upstream messages unless
// NODE_ENV=development AND MV_EXPOSE_ERRORS=1. `code`/`message` are repeated at
// the top level for screens written before this envelope.
import { randomBytes } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { Prisma } from '@prisma/client';
import { ZodError } from 'zod';
import { trace } from '@opentelemetry/api';
import { errorFields, logger } from '../log/logger.ts';
import { routeOf } from './accessLog.ts';

export class AppError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;
  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const badRequest = (message: string, details?: unknown) =>
  new AppError(400, 'VALIDATION_FAILED', message, details);
export const notFound = (what = 'Resource') => new AppError(404, 'NOT_FOUND', `${what} not found`);
export const conflict = (code: string, message: string, details?: unknown) => new AppError(409, code, message, details);
export const forbidden = (code: string, message: string) => new AppError(403, code, message);

/** UUIDv7 (RFC 9562): time-ordered request ids. */
export function uuidv7(): string {
  const b = randomBytes(16);
  const ms = BigInt(Date.now());
  for (let i = 0; i < 6; i++) b[i] = Number((ms >> BigInt(8 * (5 - i))) & 0xffn);
  b[6] = ((b[6] ?? 0) & 0x0f) | 0x70;
  b[8] = ((b[8] ?? 0) & 0x3f) | 0x80;
  const h = b.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

const REQUEST_ID = /^[0-9a-f-]{8,64}$/i;

/** Accepts a well-formed X-Request-Id from the edge, otherwise generates one. */
export function requestId(req: Request, res: Response, next: NextFunction) {
  const incoming = req.get('x-request-id');
  req.id = incoming && REQUEST_ID.test(incoming) ? incoming : uuidv7();
  res.setHeader('X-Request-Id', req.id);
  // The trace of this request carries its id, so a log line opens its trace (Phase 12.5).
  trace.getActiveSpan()?.setAttribute('mv.request_id', req.id);
  next();
}

export function sendError(res: Response, status: number, code: string, message: string, details?: unknown) {
  const id = res.getHeader('X-Request-Id');
  return res.status(status).json({
    success: false,
    code,
    message,
    error: { code, message, requestId: id, ...(details !== undefined && { details }) },
  });
}

const exposeInternals = () => process.env.NODE_ENV === 'development' && process.env.MV_EXPOSE_ERRORS === '1';

/** Maps known errors to stable codes. */
export function toAppError(err: unknown): AppError {
  if (err instanceof AppError) return err;
  if (err instanceof ZodError)
    return badRequest(
      err.issues[0]?.message ?? 'Invalid request',
      err.issues.slice(0, 20).map((i) => ({ path: i.path.join('.'), message: i.message })),
    );
  const e = err as { status?: number; statusCode?: number; code?: string; type?: string; message?: string };
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    if (err.code === 'P2002') return conflict('CONFLICT', 'This already exists');
    if (err.code === 'P2025') return notFound();
    if (err.code === 'P2003') return conflict('REFERENCE_CONFLICT', 'A related record prevents this change');
  }
  if (e?.type === 'entity.parse.failed') return badRequest('The request body is not valid JSON');
  if (e?.type === 'entity.too.large') return new AppError(413, 'PAYLOAD_TOO_LARGE', 'The request is too large');
  if (e?.code === 'LIMIT_FILE_SIZE') return new AppError(413, 'PAYLOAD_TOO_LARGE', 'The file is too large');
  const status = e?.status ?? e?.statusCode;
  if (status && status >= 400 && status < 500)
    return new AppError(
      status,
      e.code && /^[A-Z_]+$/.test(e.code) ? e.code : 'BAD_REQUEST',
      e.message ?? 'Bad request',
    );
  return new AppError(500, 'INTERNAL', 'Something went wrong. Please try again.');
}

/** Final Express error handler. */
// Express recognises an error handler by its four parameters.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction) {
  const app = toAppError(err);
  if (app.status >= 500) {
    logger.error('unhandled error', {
      requestId: req.id,
      method: req.method,
      route: routeOf(req, res),
      err: errorFields(err),
    });
  }
  if (res.headersSent) return undefined;
  const details = app.status >= 500 && exposeInternals() ? { internal: (err as Error)?.message } : app.details;
  return sendError(res, app.status, app.code, app.message, details);
}
