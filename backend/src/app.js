const express = require('express');
const cors = require('cors');
const helmet = require('helmet');

const { errorHandler, requestId, sendError } = require('./platform/http/errors.ts');
const { limiter } = require('./platform/http/rateLimit.ts');
const { csrfGuard } = require('./platform/auth/http.ts');
const { authRouter } = require('./modules/auth/routes.ts');
const { invitesRouter } = require('./modules/invites/routes.ts');
const { breakGlassRouter } = require('./modules/breakglass/routes.ts');
const { accessLogRouter } = require('./modules/accesslog/routes.ts');
const { configRouter } = require('./modules/config/routes.ts');
const { announcementsRouter } = require('./modules/announcements/routes.ts');
const { scheduleRouter } = require('./modules/schedule/routes.ts');
const { ratingsRouter } = require('./modules/ratings/routes.ts');
const { bedsRouter } = require('./modules/beds/routes.ts');
const { consultationsRouter } = require('./modules/consultations/routes.ts');
const { staffRouter } = require('./modules/staff/routes.ts');
const { invoicesRouter, paymentsRouter } = require('./modules/billing/routes.ts');
const { platformRouter } = require('./modules/platform/routes.ts');
require('./modules/platform/administration.ts'); // adds the administration routes to platformRouter
require('./modules/platform/specialties.ts'); // the specialty → workspace map (§7.0.1)
require('./modules/platform/applications.ts'); // application documents for review (N-32)
const { prescriptionsRouter } = require('./modules/prescriptions/routes.ts');
const { labRouter } = require('./modules/lab/routes.ts');
const { recordsRouter } = require('./modules/records/routes.ts');
const { imagesRouter } = require('./modules/images/routes.ts');
const { erasureRouter } = require('./modules/erasure/routes.ts');
const { encountersRouter } = require('./modules/encounters/routes.ts');
const { timelineRouter } = require('./modules/timeline/routes.ts');
const { searchRouter } = require('./modules/search/routes.ts');
const { terminologyRouter } = require('./modules/terminology/routes.ts');
const { nutritionRouter } = require('./modules/nutrition/routes.ts');
const { physioRouter } = require('./modules/physio/routes.ts');
const { psychRouter } = require('./modules/psych/routes.ts');
const { dermRouter } = require('./modules/derm/routes.ts');
const { dentalRouter } = require('./modules/dental/routes.ts');
const { telemedRouter } = require('./modules/telemed/routes.ts');
const { aiRouter } = require('./modules/ai/routes.ts');
const { consentsRouter } = require('./modules/consents/routes.ts');
const { pharmacyRouter } = require('./modules/pharmacy/routes.ts');
const { claimsRouter } = require('./modules/claims/routes.ts');
const { appointmentsRouter } = require('./modules/appointments/routes.ts');
const { doctorsRouter } = require('./modules/doctors/routes.ts');
require('./modules/doctors/onboarding.ts'); // the clinician's first-login wizard (§7.0.1)
const { patientsRouter } = require('./modules/patients/routes.ts');
const { notificationsRouter } = require('./modules/notifications/routes.ts');
const { hospitalsRouter } = require('./modules/hospitals/routes.ts');
const { assertEveryRoutePoliced, mount, policedHandler } = require('./platform/http/policy.ts');

const app = express();
// No content-derived ETags: responses carry PHI and are never cached (Cache-Control: no-store).
app.set('etag', false);
// The web tier (Next.js rewrite) and any lab proxy sit on private addresses;
// trust their X-Forwarded-For so per-IP throttling sees the real client.
app.set('trust proxy', 'loopback, linklocal, uniquelocal');

// ── Request id (UUIDv7, echoed as X-Request-Id and in every error) ────────────
app.use(requestId);

// ── Security middlewares ──────────────────────────────────────────────────────
app.use(helmet());
app.use(cors({
  origin: process.env.FRONTEND_URL || 'http://localhost:3000',
  credentials: true,
  allowedHeaders: ['Content-Type', 'X-CSRF-Token', 'X-Activity', 'Idempotency-Key', 'X-Request-Id'],
  exposedHeaders: ['X-Request-Id', 'RateLimit', 'RateLimit-Policy', 'Retry-After', 'Idempotent-Replayed'],
}));

// ── Request logging: route templates, never URLs, headers or bodies (Phase 12.1) ──
app.use(require('./platform/http/accessLog.ts').accessLog);

// ── Body parsing ──────────────────────────────────────────────────────────────
// Size limits per path (Phase 12.6, the same as the edge): 1 MiB for every JSON body except the
// AI question with an attached document (a 10 MiB file as base64) and a prescription with a
// handwritten image (7 MB base64). Multipart uploads are capped per route by multer (25 MiB).
// Webhook signatures are computed over the exact bytes received: keep them for that path only.
const keepRaw = (req, _res, buf) => {
  if (req.originalUrl.startsWith('/api/v1/payments/webhook/')) req.rawBody = Buffer.from(buf);
};
const jsonParsers = {
  ai: express.json({ limit: '12mb', verify: keepRaw }),
  prescription: express.json({ limit: '8mb', verify: keepRaw }),
  default: express.json({ limit: '1mb', verify: keepRaw }),
};
app.use((req, res, next) => {
  const path = req.path;
  const parser =
    path === '/api/v1/ai/query' ? jsonParsers.ai
    : path === '/api/v1/prescriptions' || path === '/api/v1/prescriptions/' ? jsonParsers.prescription
    : jsonParsers.default;
  return parser(req, res, next);
});
app.use(express.urlencoded({ extended: true, limit: '1mb' }));
// Express 5 leaves req.body undefined when no body was parsed; handlers predate
// that and destructure it. Phase 5 replaces this with per-route zod schemas.
app.use((req, _res, next) => {
  if (req.body === undefined) req.body = {};
  next();
});

// ── Health (before the rate limiters: probes must never be throttled) ─────────
const health = require('./platform/http/health.ts');
app.get('/health/live', policedHandler({ public: 'liveness probe for the orchestrator', tx: false }, health.live));
app.get('/health/ready', policedHandler({ public: 'readiness probe for the load balancer (dependency states, no data)', tx: false }, health.ready));

// ── Global rate limits (Valkey-backed): a per-IP ceiling, then the per-session
// default; stricter tiers are set per route ───────────────────────────────────
app.use(limiter('ip'));
app.use(limiter('default'));

// ── CSRF (double-submit, bound to the session) on every unsafe method ─────────
app.use(csrfGuard);

// ── Routes ────────────────────────────────────────────────────────────────────
// Every route carries a declared policy (platform/http/policy.ts); mount() feeds
// the route registry used by the adversarial suite and the generated docs.
mount(app, '/api/v1/auth', authRouter);
mount(app, '/api/v1/invites', invitesRouter);
mount(app, '/api/v1/break-glass', breakGlassRouter);
mount(app, '/api/v1/me', accessLogRouter);
mount(app, '/api/v1/config', configRouter);
mount(app, '/api/v1/announcements', announcementsRouter);
mount(app, '/api/v1/availability', scheduleRouter);
mount(app, '/api/v1/ratings', ratingsRouter);
mount(app, '/api/v1/beds', bedsRouter);
mount(app, '/api/v1/consultations', consultationsRouter);
mount(app, '/api/v1/staff', staffRouter);
mount(app, '/api/v1/invoices', invoicesRouter);
mount(app, '/api/v1/payments', paymentsRouter);
mount(app, '/api/v1/platform', platformRouter);
mount(app, '/api/v1/prescriptions', prescriptionsRouter);
mount(app, '/api/v1/vitals', require('./modules/vitals/routes.ts').vitalsRouter);
mount(app, '/api/v1/lab', labRouter);
mount(app, '/api/v1/records', recordsRouter);
mount(app, '/api/v1/clinical-images', imagesRouter);
mount(app, '/api/v1/erasure-requests', erasureRouter);
mount(app, '/api/v1/encounters', encountersRouter);
mount(app, '/api/v1/search', searchRouter);
mount(app, '/api/v1/terminology', terminologyRouter);
mount(app, '/api/v1/nutrition', nutritionRouter);
mount(app, '/api/v1/physio', physioRouter);
mount(app, '/api/v1/psych', psychRouter);
mount(app, '/api/v1/derm', dermRouter);
mount(app, '/api/v1/dental', dentalRouter);
mount(app, '/api/v1/telemed', telemedRouter);
mount(app, '/api/v1/ai', aiRouter);
mount(app, '/api/v1/consents', consentsRouter);
mount(app, '/api/v1/pharmacy', pharmacyRouter);
mount(app, '/api/v1/claims', claimsRouter);
mount(app, '/api/v1/appointments', appointmentsRouter);
mount(app, '/api/v1/doctors', doctorsRouter);
mount(app, '/api/v1/patients', timelineRouter);
mount(app, '/api/v1/patients', patientsRouter);
mount(app, '/api/v1/notifications', notificationsRouter);
mount(app, '/api/v1/hospitals', hospitalsRouter);

// API contract (OpenAPI 3.1, generated from the registry) — never served in production.
if (process.env.NODE_ENV !== 'production') {
  const { registeredRoutes } = require('./platform/http/policy.ts');
  const { buildOpenApi } = require('./platform/http/openapi.ts');
  const { ACTIONS } = require('./platform/authz/actions.ts');
  const { version } = require('../package.json');
  let spec = null;
  app.get('/api/v1/openapi.json', policedHandler({ public: 'API contract for developers (non-production only)', tx: false }, (_req, res) => {
    spec ??= buildOpenApi(registeredRoutes(), ACTIONS, version);
    res.json(spec);
  }));
}

// Boot refuses to continue if any route lacks a policy (brief §6 Phase 4.2).
assertEveryRoutePoliced(app);

// ── 404 ───────────────────────────────────────────────────────────────────────
app.use((_req, res) => sendError(res, 404, 'ROUTE_NOT_FOUND', 'Route not found'));

// ── Error handler ─────────────────────────────────────────────────────────────
app.use(errorHandler);

module.exports = app;
