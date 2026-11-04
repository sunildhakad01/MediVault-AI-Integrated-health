// Gate 8 / V11 (brief §6 Phase 8.2): axe-core on every screen, signed in as the role that
// uses it — 0 serious/critical violations (WCAG 2.1 A + AA rules).
// Needs: dev stack up and `node backend/scripts/e2e-seed.js` (fresh: it resets staff MFA).
// Writes test-results/axe-report.json (every violation, by route) for the gate report.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { mkdirSync, writeFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const require = createRequire(import.meta.url);
require('dotenv').config({ path: fileURLToPath(new URL('../backend/.env', import.meta.url)), quiet: true });
const backendRequire = createRequire(new URL('../backend/package.json', import.meta.url));
const { PrismaClient } = backendRequire('@prisma/client');
const { generateSync } = require('otplib');

const PASSWORD = process.env.SEED_USER_PASSWORD;
const PIN = process.env.SEED_USER_PIN;
const MAIL = process.env.E2E_MAILPIT || 'http://127.0.0.1:8025';
const db = new PrismaClient({ datasources: { db: { url: process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL } } });
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];
const results = [];

test.describe.configure({ mode: 'serial' });
// Each group visits up to 16 screens that the dev server compiles on first visit.
test.setTimeout(600_000);

const SCREEN_LIMIT_MS = 90_000;
const withLimit = (p, ms) =>
  Promise.race([p, new Promise((_, reject) => setTimeout(() => reject(new Error(`no result within ${ms / 1000} s`)), ms))]);

// A style or script the Content-Security-Policy blocks fails silently on the page; the crawl hears it.
const cspViolations = new Set();
const listening = new WeakSet();
const listenForCsp = (page, route) => {
  page.__route = route;
  if (listening.has(page)) return;
  listening.add(page);
  page.on('console', (m) => {
    if (m.type() === 'error' && /Content Security Policy/i.test(m.text())) cspViolations.add(`${page.__route}: ${m.text().slice(0, 200)}`);
  });
};

/** One screen: at most 90 s, retried once; a screen that still fails is recorded as a failure. */
async function audit(page, route) {
  listenForCsp(page, route);
  for (let attempt = 1; ; attempt++) {
    try {
      await withLimit(auditOnce(page, route), SCREEN_LIMIT_MS);
      return;
    } catch (err) {
      if (attempt === 2) {
        results.push({ route, url: page.url(), violations: [{ id: 'audit-failed', impact: 'critical', help: err.message, nodes: [], count: 1 }] });
        return;
      }
    }
  }
}

async function auditOnce(page, route) {
  // A client-side redirect still running from the previous screen can abort this navigation;
  // let it settle and navigate again once.
  await page.goto(route, { waitUntil: 'load' }).catch(async (err) => {
    if (!/ERR_ABORTED|interrupted|ERR_EMPTY_RESPONSE|ERR_CONNECTION_REFUSED/.test(err.message)) throw err;
    await page.waitForTimeout(3_000);
    await page.goto(route, { waitUntil: 'load' });
  });
  // Let data load and client-only widgets mount.
  await page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => page.waitForTimeout(1_500));
  // A page that redirects or reloads while axe runs is analysed again once it has settled.
  const analyze = () => new AxeBuilder({ page }).withTags(TAGS).analyze();
  const { violations } = await analyze().catch(async (err) => {
    if (!/Execution context was destroyed/.test(err.message)) throw err;
    await page.waitForLoadState('load');
    await page.waitForTimeout(1_500);
    return analyze();
  });
  const bad = violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  results.push({
    route,
    url: page.url(),
    violations: bad.map((v) => ({
      id: v.id,
      impact: v.impact,
      help: v.help,
      nodes: v.nodes.slice(0, 5).map((n) => ({ target: n.target.join(' '), summary: n.failureSummary?.split('\n')[1]?.trim() })),
      count: v.nodes.length,
    })),
  });
}

async function staffSignIn(page, email) {
  await page.goto('/login/?as=staff');
  await page.getByRole('button', { name: 'Doctor & hospital staff' }).click();
  await page.fill('#mv-identifier', email);
  await page.fill('#mv-secret', PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByAltText('Authenticator QR code')).toBeVisible();
  const secret = (await page.locator('code').first().textContent()).trim();
  await page.locator('input[autocomplete="one-time-code"]').fill(generateSync({ secret }));
  await page.getByRole('button', { name: 'Turn on two-step verification' }).click();
  await page.getByLabel('I have saved my recovery codes').check();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'));
  const pin = page.getByRole('dialog', { name: 'Set your session PIN' });
  if (await pin.waitFor({ timeout: 8_000 }).then(() => true, () => false)) {
    await page.getByRole('textbox', { name: 'Session PIN' }).fill('482915');
    await page.getByRole('button', { name: 'Set session PIN' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  }
}

async function otpFor(address, after) {
  for (let i = 0; i < 40; i++) {
    const list = await (await fetch(`${MAIL}/api/v1/messages?limit=30`)).json();
    const m = list.messages.find((x) => x.To.some((t) => t.Address.toLowerCase() === address) && new Date(x.Created) >= after);
    if (m) {
      const full = await (await fetch(`${MAIL}/api/v1/message/${m.ID}`)).json();
      const code = (full.HTML || '').match(/>(\d{6})</) || (full.Text || '').match(/\b(\d{6})\b/);
      if (code) return code[1];
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`no OTP delivered to ${address}`);
}

async function patientSignIn(page) {
  await page.goto('/login/');
  const started = new Date(Date.now() - 2_000);
  await page.fill('#mv-identifier', 'e2e.patient@test.mv');
  await page.fill('#mv-secret', PIN);
  await page.getByRole('button', { name: 'Sign in' }).click();
  const otp = page.locator('input[autocomplete="one-time-code"]');
  if (await otp.waitFor({ timeout: 8_000 }).then(() => true, () => false)) {
    await otp.fill(await otpFor('e2e.patient@test.mv', started));
    await page.getByRole('button', { name: /Verify/ }).click();
  }
  await page.waitForURL('**/patient/dashboard/**');
}

let fx;
test.beforeAll(async () => {
  if (!PASSWORD || !PIN) throw new Error('SEED_USER_PASSWORD / SEED_USER_PIN must be set in backend/.env');
  const patient = await db.patient.findFirstOrThrow({ where: { user: { email: 'e2e.patient@test.mv' } } });
  const doctor = await db.doctor.findFirstOrThrow({ where: { user: { email: 'e2e.doctor@test.mv' } } });
  const appt = await db.appointment.findFirstOrThrow({
    where: { patientId: patient.id, doctorId: doctor.id, hospitalId: doctor.hospitalId },
    orderBy: { createdAt: 'desc' },
  });
  // Consent so the clinical screens render their content, not the access message.
  const grant = await db.consentGrant.create({
    data: {
      patientId: patient.id,
      granteeUserId: doctor.userId,
      categories: ['DEMOGRAPHICS', 'ENCOUNTERS', 'PRESCRIPTIONS', 'LAB', 'DOCUMENTS'],
      purpose: 'TREATMENT',
      validUntil: new Date(Date.now() + 3600_000),
      grantedBy: patient.userId,
    },
  });
  await db.consentEvent.create({
    data: { grantId: grant.id, patientId: patient.id, type: 'GRANTED', actorUserId: patient.userId, details: { source: 'e2e-a11y' } },
  });
  fx = { patient, doctor, appt, grant };
});

test.afterAll(async () => {
  // Leave the staff accounts as e2e-seed does (no TOTP, no session PIN), so specs that
  // enrol them through the UI (auth.spec) do not depend on running before this one.
  const staff = await db.user.findMany({
    where: { email: { in: ['e2e.doctor@test.mv', 'e2e.hadmin@test.mv', 'e2e.admin@test.mv'] } },
    select: { userId: true },
  });
  const ids = staff.map((u) => u.userId);
  await db.mfaFactor.updateMany({ where: { userId: { in: ids }, disabledAt: null }, data: { disabledAt: new Date() } });
  await db.recoveryCode.updateMany({ where: { userId: { in: ids }, usedAt: null }, data: { usedAt: new Date() } });
  await db.user.updateMany({ where: { userId: { in: ids } }, data: { sessionPinHash: null } });
  if (fx?.grant) {
    await db.consentGrant.update({ where: { id: fx.grant.id }, data: { revokedAt: new Date(), revokedBy: fx.patient.userId, revokeReason: 'e2e-a11y done' } });
    await db.consentEvent.create({
      data: { grantId: fx.grant.id, patientId: fx.patient.id, type: 'REVOKED', actorUserId: fx.patient.userId, details: { source: 'e2e-a11y' } },
    });
  }
  await db.$disconnect();
  mkdirSync('test-results', { recursive: true });
  writeFileSync('test-results/axe-report.json', JSON.stringify(results, null, 2));
  const total = results.reduce((n, r) => n + r.violations.length, 0);
  console.log(`axe: ${results.length} screens, ${total} serious/critical rule violations`);
  for (const r of results.filter((x) => x.violations.length)) {
    console.log(`  ${r.route}: ${r.violations.map((v) => `${v.id}(${v.count})`).join(', ')}`);
  }
});

const PUBLIC = ['/', '/login/', '/login/?as=staff', '/register/', '/register/role-select/', '/register/doctor/', '/register/practice/', '/forgot-password/', '/forgot-pin/', '/admin/login/', '/hospital/login/', '/hospital/register/', '/invite/accept/?token=invalid-token-for-a11y'];
const PATIENT = ['/patient/dashboard/', '/patient/appointment/', '/patient/appointments/', '/patient/consents/', '/patient/access-log/', '/patient/devices/', '/patient/history/', '/patient/invoices/', '/patient/lab-reports/', '/patient/medication-reminders/', '/patient/notifications/', '/patient/prescriptions/', '/patient/profile/', '/patient/records/', '/patient/erasure/', '/patient/diet-plan/', '/patient/exercise-plan/', '/patient/therapy/', '/patient/skin/', '/patient/dental/', '/ai-vaidya/'];
const DOCTOR = ['/doctor/dashboard/', '/doctor/appointments/', '/doctor/availability/', '/doctor/imaging/', '/doctor/lab-orders/', '/doctor/patients/', '/doctor/profile/', '/doctor/records/', '/doctor/practice/', '/doctor/onboarding/', '/hospital/break-glass/'];
const HOSPITAL = ['/hospital/dashboard/', '/hospital/beds/', '/hospital/billing/', '/hospital/claims/', '/hospital/compliance/', '/hospital/departments/', '/hospital/doctors/', '/hospital/lab/', '/hospital/notifications/', '/hospital/pharmacy/', '/hospital/profile/', '/hospital/staff/', '/hospital/status/', '/hospital/erasure/'];
const ADMIN = ['/admin/dashboard/', '/admin/analytics/', '/admin/announcements/', '/admin/appointments/', '/admin/audit-logs/', '/admin/config/', '/admin/doctors/', '/admin/hospitals/', '/admin/patients/', '/admin/profile/', '/admin/revenue/', '/admin/team/', '/admin/specialties/'];

test('public screens', async ({ page }) => {
  for (const r of PUBLIC) await audit(page, r);
});

test('patient screens', async ({ page }) => {
  await patientSignIn(page);
  for (const r of PATIENT) await audit(page, r);
});

test('doctor screens (incl. patient chart, consultation, teleconsult)', async ({ page }) => {
  await staffSignIn(page, 'e2e.doctor@test.mv');
  for (const r of DOCTOR) await audit(page, r);
  await audit(page, `/doctor/patients/${fx.patient.id}/`);
  await audit(page, `/doctor/consultation/?appointmentId=${fx.appt.id}`);
  await audit(page, `/consult/${fx.appt.id}/`);
});

test('hospital admin screens', async ({ page }) => {
  await staffSignIn(page, 'e2e.hadmin@test.mv');
  for (const r of HOSPITAL) await audit(page, r);
  await audit(page, `/hospital/doctors/${fx.doctor.id}/`);
});

test('platform admin screens', async ({ page }) => {
  await staffSignIn(page, 'e2e.admin@test.mv');
  for (const r of ADMIN) await audit(page, r);
});

test('no screen trips the Content-Security-Policy', () => {
  expect([...cspViolations]).toEqual([]);
});

test('0 serious/critical violations on every screen (Gate 8)', () => {
  const failing = results.filter((r) => r.violations.length);
  expect(failing.map((r) => `${r.route}: ${r.violations.map((v) => v.id).join(', ')}`)).toEqual([]);
});
