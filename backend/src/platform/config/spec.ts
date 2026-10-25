// Every environment variable the API reads, in one place (brief §6 Phase 1.3).
// `npm run env:example -w backend` renders backend/.env.example from this file.
import { z } from 'zod';

/** Values that were published (repo history, docs, defaults) and must never be accepted. */
const KNOWN_WEAK = new Set([
  'change_this_secret_in_production',
  'mv-dev-hmac-secret-not-for-prod',
  'medivault123',
  'secret',
  'changeme',
  'password',
  'test_secret',
  'admin123',
  'adminpw',
  '123456',
]);

export type Group = 'core' | 'auth' | 'files' | 'email' | 'sms' | 'payments' | 'ai' | 'abdm' | 'seed';

export interface EnvVar {
  schema: z.ZodType;
  description: string;
  group: Group;
  /** Secret values: `KEY_FILE` may point at a Docker secret; never logged. */
  secret?: boolean;
  /** Shown in .env.example; secrets always render empty. */
  example?: string;
}

const strongSecret = (min: number) =>
  z
    .string()
    .min(min, `must be at least ${min} characters`)
    .refine((v) => !KNOWN_WEAK.has(v), 'is a known-weak / previously published value');

const postgresUrl = z
  .string()
  .regex(/^postgres(ql)?:\/\//, 'must be a postgresql:// URL')
  .refine((v) => {
    try {
      return !KNOWN_WEAK.has(decodeURIComponent(new URL(v).password));
    } catch {
      return false;
    }
  }, 'database password is missing or a known-weak value');

const redisUrl = z.string().regex(/^rediss?:\/\//, 'must be a redis:// or rediss:// URL');
const port = z.coerce.number().int().min(1).max(65535);
const bool = z.stringbool();
const optional = z.string().min(1).optional();

export const ENV: Record<string, EnvVar> = {
  NODE_ENV: {
    group: 'core',
    description: 'Runtime mode',
    schema: z.enum(['development', 'test', 'production']).default('development'),
    example: 'development',
  },
  PORT: { group: 'core', description: 'HTTP port', schema: port.default(3002), example: '3002' },
  LOG_LEVEL: {
    group: 'core',
    description: 'Log level (pino): JSON lines on stdout, identifiers redacted',
    schema: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
    example: 'info',
  },
  MV_SERVICE_NAME: {
    group: 'core',
    description: 'The `service` field on every log line (api, worker)',
    schema: z.string().max(40).default('api'),
    example: 'api',
  },
  METRICS_PORT: {
    group: 'core',
    description: 'Prometheus /metrics port, on the internal network only (unset = no metrics server)',
    schema: port.optional(),
    example: '9464',
  },
  OTEL_EXPORTER_OTLP_ENDPOINT: {
    group: 'core',
    description: 'OTLP/HTTP endpoint for traces (Tempo); unset = tracing off. Spans never carry URLs or bodies',
    schema: z.url().optional(),
    example: 'http://tempo:4318',
  },
  APP_NAME: {
    group: 'core',
    description: 'Product name used in emails',
    schema: z.string().default('MediVault'),
    example: 'MediVault',
  },
  FRONTEND_URL: {
    group: 'core',
    description: 'Public web origin (CORS, links in emails)',
    schema: z.url().default('http://localhost:3000'),
    example: 'http://localhost:3000',
  },
  DATABASE_URL: {
    group: 'core',
    secret: true,
    description:
      'PostgreSQL connection string of the API runtime role mv_app (RLS applies; never the owner or a superuser)',
    schema: postgresUrl,
  },
  REDIS_URL: { group: 'core', secret: true, description: 'Valkey URL including the password', schema: redisUrl },
  MIGRATION_DATABASE_URL: {
    group: 'core',
    secret: true,
    description: 'Owner/admin connection used only by `npm run prisma:migrate` (never by the running API)',
    schema: postgresUrl.optional(),
  },
  AUDIT_SEALER_DATABASE_URL: {
    group: 'core',
    secret: true,
    description: 'Worker only: mv_audit_sealer connection that hash-chains audit rows',
    schema: postgresUrl.optional(),
  },

  MV_KEK: {
    group: 'auth',
    secret: true,
    description: 'Key-encryption key: 32 random bytes, base64 (wraps MFA secrets now, file keys in Phase 6)',
    schema: strongSecret(44).refine((v) => Buffer.from(v, 'base64').length === 32, 'must be 32 bytes, base64-encoded'),
  },
  MV_KEK_ID: {
    group: 'auth',
    description: 'Identifier of the current KEK (stored with every wrapped key)',
    schema: z
      .string()
      .regex(/^[a-z0-9-]{1,32}$/)
      .default('kek-1'),
    example: 'kek-1',
  },
  AUTH_STAFF_LOCK_MINUTES: {
    group: 'auth',
    description: 'Staff idle-lock overlay after (minutes)',
    schema: z.coerce.number().int().min(1).max(60).default(5),
    example: '5',
  },
  AUTH_STAFF_IDLE_MINUTES: {
    group: 'auth',
    description: 'Staff session idle expiry (minutes)',
    schema: z.coerce.number().int().min(5).max(120).default(15),
    example: '15',
  },
  AUTH_STAFF_ABSOLUTE_HOURS: {
    group: 'auth',
    description: 'Staff session absolute lifetime (hours)',
    schema: z.coerce.number().int().min(1).max(24).default(12),
    example: '12',
  },
  AUTH_PATIENT_IDLE_MINUTES: {
    group: 'auth',
    description: 'Patient session idle expiry (minutes)',
    schema: z.coerce.number().int().min(5).max(240).default(30),
    example: '30',
  },
  AUTH_PATIENT_ABSOLUTE_DAYS: {
    group: 'auth',
    description: 'Patient session absolute lifetime (days)',
    schema: z.coerce.number().int().min(1).max(30).default(7),
    example: '7',
  },
  AUTH_OTP_MAX_PER_HOUR: {
    group: 'auth',
    description: 'One-time codes sent to one phone/email per hour (abuse and SMS-cost limit)',
    schema: z.coerce.number().int().min(1).max(100).default(5),
    example: '5',
  },
  AUTH_STEP_UP_MINUTES: {
    group: 'auth',
    description: 'Step-up re-authentication validity (minutes)',
    schema: z.coerce.number().int().min(1).max(15).default(5),
    example: '5',
  },
  RATE_LIMIT_LOGIN_ATTEMPTS: {
    group: 'auth',
    description: 'Failed logins before the account starts locking (exponential back-off)',
    schema: z.coerce.number().int().min(1).default(5),
    example: '5',
  },

  EMAIL_HOST: { group: 'email', description: 'SMTP host (dev: mailpit)', schema: optional, example: 'mailpit' },
  EMAIL_PORT: { group: 'email', description: 'SMTP port', schema: port.default(587), example: '1025' },
  EMAIL_SECURE: { group: 'email', description: 'SMTP over TLS', schema: bool.default(false), example: 'false' },
  EMAIL_USER: { group: 'email', description: 'SMTP user (empty for Mailpit)', schema: z.string().optional() },
  EMAIL_PASSWORD: { group: 'email', secret: true, description: 'SMTP password', schema: z.string().optional() },
  EMAIL_FROM: {
    group: 'email',
    description: 'From address',
    schema: z.string().default('noreply@medivault.health'),
    example: 'noreply@medivault.health',
  },

  TWILIO_ACCOUNT_SID: { group: 'sms', description: 'Twilio account (SMS provider 1)', schema: optional },
  TWILIO_AUTH_TOKEN: { group: 'sms', secret: true, description: 'Twilio token', schema: optional },
  TWILIO_FROM_NUMBER: { group: 'sms', description: 'Twilio sender number', schema: optional },
  MSG91_API_KEY: { group: 'sms', secret: true, description: 'MSG91 key (SMS provider 2)', schema: optional },
  MSG91_TEMPLATE_ID: { group: 'sms', description: 'MSG91 flow template', schema: optional },

  CLAMAV_HOST: {
    group: 'files',
    description: 'ClamAV daemon (clamd) host; every upload is scanned and refused while it is unreachable',
    example: 'clamav',
    schema: z.string().min(1).default('clamav'),
  },
  CLAMAV_PORT: { group: 'files', description: 'clamd TCP port', example: '3310', schema: port.default(3310) },
  CLAMAV_TIMEOUT_MS: {
    group: 'files',
    description: 'Time allowed for one scan before the upload is refused',
    schema: z.coerce.number().int().min(1000).max(120_000).default(30_000),
  },
  TURN_URLS: {
    group: 'core',
    description:
      'Comma-separated STUN/TURN URLs for teleconsults (e.g. stun:turn.example.in:3478,turn:turn.example.in:3478)',
    schema: optional,
  },
  TURN_SECRET: {
    group: 'core',
    secret: true,
    description: 'Shared secret with coturn (static-auth-secret); signs short-lived TURN credentials',
    schema: z.string().min(32).optional(),
  },
  TURN_TTL_SECONDS: {
    group: 'core',
    description: 'Lifetime of issued TURN credentials',
    schema: z.coerce.number().int().min(300).max(86_400).default(3_600),
  },
  SHUTDOWN_DRAIN_MS: {
    group: 'core',
    description: 'After SIGTERM: how long readiness reports 503 before the listener closes',
    schema: z.coerce.number().int().min(0).max(60_000).default(3_000),
  },
  SHUTDOWN_TIMEOUT_MS: {
    group: 'core',
    description: 'Hard limit for in-flight requests to finish after SIGTERM',
    schema: z.coerce.number().int().min(1_000).max(120_000).default(30_000),
  },
  MV_KEK_PREVIOUS: {
    group: 'core',
    secret: true,
    description:
      'The previous KEK (base64, 32 bytes) while `npm run keys:rotate` re-wraps data keys; remove afterwards',
    schema: optional,
  },
  MV_KEK_PREVIOUS_ID: { group: 'core', description: 'Key id of MV_KEK_PREVIOUS', schema: optional },
  PAYMENTS_MODE: {
    group: 'payments',
    description: 'razorpay | mock | off. mock (test payments, labelled in the UI) is refused when NODE_ENV=production',
    example: 'mock',
    schema: z.enum(['razorpay', 'mock', 'off']).default('off'),
  },
  RAZORPAY_KEY_ID: { group: 'payments', description: 'Razorpay key id (PAYMENTS_MODE=razorpay)', schema: optional },
  RAZORPAY_KEY_SECRET: { group: 'payments', secret: true, description: 'Razorpay key secret', schema: optional },
  RAZORPAY_WEBHOOK_SECRET: {
    group: 'payments',
    secret: true,
    description: 'Secret that signs Razorpay webhooks (X-Razorpay-Signature)',
    schema: optional,
  },

  AI_SERVICE_URL: {
    group: 'ai',
    description: 'AI-Vaidya service base URL (internal network only); unset = the assistant answers 503',
    example: 'http://ai-vaidya:8010',
    schema: z.url().optional(),
  },
  AI_SERVICE_SIGNING_KEY: {
    group: 'ai',
    secret: true,
    description:
      'Ed25519 private key seed (32 bytes, base64) that signs the 60-second internal tokens the AI service accepts; the service holds only the public key (`npm run ai:keys -w services/ai-vaidya`)',
    schema: z
      .string()
      .refine((v) => Buffer.from(v, 'base64').length === 32, 'must be 32 bytes, base64')
      .optional(),
  },
  AI_COST_USD_INR: {
    group: 'ai',
    description: 'Rupees per US dollar for recording model cost in ai_audit (unset = cost not recorded)',
    schema: z.coerce.number().positive().optional(),
  },
  AI_DAILY_TOKENS_USER: {
    group: 'ai',
    description: 'Model tokens one user may use per day (IST); further questions get 429 AI_DAILY_LIMIT',
    schema: z.coerce.number().int().min(1).default(200_000),
    example: '200000',
  },
  AI_DAILY_TOKENS_HOSPITAL: {
    group: 'ai',
    description: "Model tokens one hospital's staff may use together per day (IST)",
    schema: z.coerce.number().int().min(1).default(2_000_000),
    example: '2000000',
  },
  AI_DAILY_COST_INR_USER: {
    group: 'ai',
    description: 'Rupees of priced model cost one user may use per day (unset = tokens cap only)',
    schema: z.coerce.number().positive().optional(),
  },
  AI_DAILY_COST_INR_HOSPITAL: {
    group: 'ai',
    description: 'Rupees of priced model cost one hospital may use per day (unset = tokens cap only)',
    schema: z.coerce.number().positive().optional(),
  },
  ABDM_CLIENT_ID: { group: 'abdm', description: 'ABDM sandbox client id', schema: optional },
  ABDM_CLIENT_SECRET: { group: 'abdm', secret: true, description: 'ABDM sandbox client secret', schema: optional },
  ABDM_BASE_URL: { group: 'abdm', description: 'ABDM gateway base URL', schema: z.url().optional() },

  SEED_USER_PIN: {
    group: 'seed',
    secret: true,
    description: 'prisma/seed/dev.ts: PIN for every synthetic seeded user (6 digits, no repeats/sequences)',
    schema: z
      .string()
      .regex(/^\d{6}$/)
      .optional(),
  },
  SEED_USER_PASSWORD: {
    group: 'seed',
    secret: true,
    description:
      'prisma/seed/dev.ts: password for every synthetic seeded staff/clinician/admin (≥ 10 chars, not breached)',
    schema: z.string().min(10).max(128).optional(),
  },
};
