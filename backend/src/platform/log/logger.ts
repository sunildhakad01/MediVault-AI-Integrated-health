// Structured logging (brief Phase 12.1, Audit §17). pino, JSON to stdout, one line per event.
// Nothing that identifies a person reaches a log line:
//   • fields: pino redacts the auth / cookie headers; every other object is scrubbed by key name
//     (pin, password, otp, token, phone, email, name, address, abha*, aadhaar*, …) at any depth;
//   • text: messages have identifier patterns masked (e-mail, phone, Aadhaar, ABHA, MRN, record
//     and session ids), so an error message quoting a value does not leak it;
//   • requests: logged with the route template (`/api/v1/patients/:id`), never the URL or body
//     (platform/http/accessLog.ts).
import pino from 'pino';

const REDACTED = '[redacted]';

/** Keys whose value is never logged, wherever they appear (case-insensitive, whole key). */
const SECRET_KEY =
  /^(authorization|cookie|set-cookie|x-csrf-token|pin|pinhash|password|passwordhash|secret|otp|code|token|refreshtoken|accesstoken|idtoken|csrf|phone|mobile|email|name|firstname|lastname|fullname|address|dob|dateofbirth|query|prompt|body)$/i;
/** Key prefixes: ABHA and Aadhaar in any form (abhaNumber, aadhaar_last4, …). */
const SECRET_PREFIX = /^(abha|aadhaar|aadhar)/i;

/** Fields logged as they are: they identify a request or a job, never a person. */
const OPERATIONAL_KEY =
  /^(requestId|route|method|status|ms|service|level|time|role|jobId|job|queue|topic|eventId|table)$/;

const MAX_DEPTH = 6;

/** A copy of `value` with secret keys replaced; cycles and depth are bounded. */
export function scrub(value: unknown, depth = 0, seen = new WeakSet<object>()): unknown {
  if (typeof value === 'string') return scrubText(value);
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Date) return value;
  if (seen.has(value)) return '[cycle]';
  if (depth >= MAX_DEPTH) return '[depth]';
  seen.add(value);
  if (Array.isArray(value)) return value.map((v) => scrub(v, depth + 1, seen));
  if (value instanceof Error) return errorFields(value);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (SECRET_KEY.test(k) || SECRET_PREFIX.test(k)) out[k] = REDACTED;
    // Operational fields keep their value (a request id is a UUID, not a person's identifier).
    else if (OPERATIONAL_KEY.test(k) && (typeof v === 'string' || typeof v === 'number')) out[k] = v;
    else out[k] = scrub(v, depth + 1, seen);
  }
  return out;
}

// Identifier patterns masked in free text. Order matters: longer / more specific first.
const TEXT_PATTERNS: Array<[RegExp, string]> = [
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]'],
  [/\b[a-z0-9._-]+@(abdm|sbx)\b/gi, '[abha-address]'],
  [/\b\d{2}-\d{4}-\d{4}-\d{4}\b/g, '[abha]'],
  [/\b\d{4}[ -]?\d{4}[ -]?\d{4}\b/g, '[aadhaar]'],
  [/\+91[ -]?[6-9]\d{4}[ -]?\d{5}\b/g, '[phone]'],
  [/\b[6-9]\d{4}[ -]?\d{5}\b/g, '[phone]'],
  [/\bMV-[A-Z0-9]{6,}\b/g, '[mrn]'],
  [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '[uuid]'],
  [/\bc[a-z0-9]{24}\b/g, '[id]'],
  [/\b[0-9a-f]{64}\b/gi, '[hash]'],
];

/** Masks identifier patterns in a string (messages, error text). */
export function scrubText(text: string): string {
  let out = text;
  for (const [re, label] of TEXT_PATTERNS) out = out.replace(re, label);
  return out;
}

/**
 * What an error contributes to a log line: its name and code, the first line of its message
 * (scrubbed — Prisma's messages quote query arguments on later lines), and the stack frames.
 */
export function errorFields(err: unknown): Record<string, unknown> {
  if (!(err instanceof Error)) return { message: scrubText(String(err)).slice(0, 300) };
  const e = err as Error & { code?: unknown };
  const firstLine = (e.message ?? '').split('\n').find((l) => l.trim()) ?? '';
  const frames = (e.stack ?? '')
    .split('\n')
    .filter((l) => /^\s+at /.test(l))
    .slice(0, 12)
    .map((l) => scrubText(l.trim()));
  // `type` / `errorCode`, not `name` / `code`: those keys are scrubbed (a person's name, an OTP code).
  return {
    type: e.name,
    ...(typeof e.code === 'string' || typeof e.code === 'number' ? { errorCode: e.code } : {}),
    message: scrubText(firstLine).slice(0, 300),
    stack: frames,
  };
}

export function createLogger(destination?: pino.DestinationStream) {
  return pino(
    {
      level: process.env.LOG_LEVEL || 'info',
      base: { service: process.env.MV_SERVICE_NAME || 'api' },
      timestamp: pino.stdTimeFunctions.isoTime,
      messageKey: 'msg',
      // Errors arrive already shaped by errorFields (scrubbed); pino's own `err` serializer would
      // overwrite their type with the constructor name.
      serializers: { err: (v: unknown) => v },
      redact: {
        paths: [
          'req.headers.authorization',
          'req.headers.cookie',
          'req.headers["x-csrf-token"]',
          'res.headers["set-cookie"]',
        ],
        censor: REDACTED,
      },
      formatters: {
        level: (label) => ({ level: label }),
        log: (obj) => scrub(obj) as Record<string, unknown>,
      },
    },
    destination,
  );
}

type Meta = Record<string, unknown> | Error | undefined;

/**
 * The call shape the code base already uses — `logger.warn(message, meta?)` — on top of pino.
 * The message is scrubbed; meta is scrubbed by the log formatter.
 */
export function wrap(base: pino.Logger) {
  const at =
    (level: 'debug' | 'info' | 'warn' | 'error') =>
    (message: unknown, meta?: Meta): void => {
      const msg = typeof message === 'string' ? scrubText(message) : scrubText(String(message));
      if (meta instanceof Error) base[level]({ err: errorFields(meta) }, msg);
      else if (meta) base[level](meta, msg);
      else base[level](msg);
    };
  return { debug: at('debug'), info: at('info'), warn: at('warn'), error: at('error'), pino: base };
}

export const logger = wrap(createLogger());
export default logger;
