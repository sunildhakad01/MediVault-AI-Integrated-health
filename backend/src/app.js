const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');

const contractRoutes = require('./routes/contract.routes');
const adminRoutes = require('./routes/admin.routes');
const hospitalRoutes = require('./routes/hospital.routes');
const doctorRoutes = require('./routes/doctor.routes');
const patientRoutes = require('./routes/patient.routes');
const prescriptionRoutes = require('./routes/prescription.routes');
const labReportRoutes = require('./routes/labReport.routes');
const invoiceRoutes = require('./routes/invoice.routes');
const availabilityRoutes = require('./routes/availability.routes');
const consultationRoutes = require('./routes/consultation.routes');
const announcementRoutes = require('./routes/announcement.routes');
const staffRoutes = require('./routes/staff.routes');
const configRoutes = require('./routes/config.routes');
const bedRoutes = require('./routes/bed.routes');
const paymentRoutes = require('./routes/payment.routes');
const errorMiddleware = require('./middlewares/error.middleware');
const logger = require('./utils/logger.util');
const { csrfGuard } = require('./platform/auth/http.ts');
const { authRouter } = require('./modules/auth/routes.ts');
const { invitesRouter } = require('./modules/invites/routes.ts');
const { breakGlassRouter } = require('./modules/breakglass/routes.ts');
const { accessLogRouter } = require('./modules/accesslog/routes.ts');
const { assertEveryRoutePoliced, mount, policedHandler } = require('./platform/http/policy.ts');

const app = express();
// The web tier (Next.js rewrite) and any lab proxy sit on private addresses;
// trust their X-Forwarded-For so per-IP throttling sees the real client.
app.set('trust proxy', 'loopback, linklocal, uniquelocal');

// ── Security middlewares ──────────────────────────────────────────────────────
app.use(helmet());
app.use(cors({
  origin: process.env.FRONTEND_URL || 'http://localhost:3000',
  credentials: true,
  allowedHeaders: ['Content-Type', 'X-CSRF-Token', 'X-Activity', 'Idempotency-Key'],
}));

// ── Request logging ───────────────────────────────────────────────────────────
app.use(morgan('combined', { stream: { write: msg => logger.info(msg.trim()) } }));

// ── Body parsing ──────────────────────────────────────────────────────────────
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));
// Express 5 leaves req.body undefined when no body was parsed; handlers predate
// that and destructure it. Phase 5 replaces this with per-route zod schemas.
app.use((req, _res, next) => {
  if (req.body === undefined) req.body = {};
  next();
});

// ── Health check ──────────────────────────────────────────────────────────────
app.get('/health', policedHandler({ public: 'liveness probe for the orchestrator', tx: false }, (_req, res) => res.json({ status: 'ok', version: '2.0.0' })));

// ── CSRF (double-submit, bound to the session) on every unsafe method ─────────
app.use(csrfGuard);

// ── Routes ────────────────────────────────────────────────────────────────────
// Every route carries a declared policy (platform/http/policy.ts); mount() feeds
// the route registry used by the adversarial suite and the generated docs.
mount(app, '/api/v1/auth', authRouter);
mount(app, '/api/v1/invites', invitesRouter);
mount(app, '/api/v1/break-glass', breakGlassRouter);
mount(app, '/api/v1/me', accessLogRouter);
mount(app, '/api/contracts', contractRoutes);
mount(app, '/api/admin', adminRoutes);
mount(app, '/api/hospital', hospitalRoutes);
mount(app, '/api/doctor', doctorRoutes);
mount(app, '/api/patient', patientRoutes);
mount(app, '/api/prescriptions', prescriptionRoutes);
mount(app, '/api/lab', labReportRoutes);
mount(app, '/api/invoices', invoiceRoutes);
mount(app, '/api/availability', availabilityRoutes);
mount(app, '/api/consultations', consultationRoutes);
mount(app, '/api/admin/announcements', announcementRoutes);
mount(app, '/api/hospital/staff', staffRoutes);
mount(app, '/api/config', configRoutes);
mount(app, '/api/beds', bedRoutes);
mount(app, '/api/payments', paymentRoutes);
mount(app, '/api/consents', require('./routes/consent.routes'));
mount(app, '/api/ratings', require('./routes/rating.routes'));
mount(app, '/api/records', require('./routes/record.routes'));
mount(app, '/api', require('./routes/claimsPharmacy.routes'));

// Boot refuses to continue if any route lacks a policy (brief §6 Phase 4.2).
assertEveryRoutePoliced(app);

// ── 404 ───────────────────────────────────────────────────────────────────────
app.use((_req, res) => res.status(404).json({ success: false, message: 'Route not found' }));

// ── Error handler ─────────────────────────────────────────────────────────────
app.use(errorMiddleware);

module.exports = app;
