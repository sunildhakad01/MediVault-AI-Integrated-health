// Phase 13 hospital journeys (brief §6 Phase 13): reception books a walk-in and is warned about a
// duplicate registration; a nurse records vitals; billing creates an invoice and settles it; a
// doctor opens emergency (break-glass) access and the hospital administrator reviews it.
// Each staff member signs in through the real UI (password; authenticator enrolment where mandatory).
// Needs: dev stack up (API, worker, web) and `node backend/scripts/e2e-seed.js`.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const require = createRequire(import.meta.url);
require('dotenv').config({ path: fileURLToPath(new URL('../backend/.env', import.meta.url)), quiet: true });
const backendRequire = createRequire(new URL('../backend/package.json', import.meta.url));
const { PrismaClient } = backendRequire('@prisma/client');
const { generateSync } = require('otplib');

const PASSWORD = process.env.SEED_USER_PASSWORD;
const db = new PrismaClient({ datasources: { db: { url: process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL } } });
const stamp = Date.now();
const axeFindings = [];

let patient;
let doctor;
let hospitalGrant;

test.describe.configure({ mode: 'serial' });

async function axe(p, label) {
  const r = await new AxeBuilder({ page: p }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  for (const v of r.violations.filter((x) => x.impact === 'serious' || x.impact === 'critical'))
    axeFindings.push(`${label}: ${v.id} (${v.nodes.length}) ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`);
}

/** Signs a seeded staff member in from scratch: authenticator enrolment where mandatory, the session PIN if asked. */
async function staffSignIn(browser, email) {
  const user = await db.user.findUniqueOrThrow({ where: { email }, select: { userId: true } });
  await db.mfaFactor.updateMany({ where: { userId: user.userId, disabledAt: null }, data: { disabledAt: new Date() } });
  await db.recoveryCode.updateMany({ where: { userId: user.userId, usedAt: null }, data: { usedAt: new Date() } });
  await db.user.update({ where: { userId: user.userId }, data: { sessionPinHash: null } });
  const ctx = await browser.newContext();
  const p = await ctx.newPage();
  await p.goto('/login/?as=staff');
  await p.getByRole('button', { name: 'Doctor & hospital staff' }).click();
  await p.fill('#mv-identifier', email);
  await p.fill('#mv-secret', PASSWORD);
  await p.getByRole('button', { name: 'Sign in' }).click();
  // Two-step verification is mandatory for doctors and administrators (platform/auth/policy.ts).
  const qr = p.getByAltText('Authenticator QR code');
  await Promise.race([qr.waitFor({ timeout: 30_000 }), p.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 30_000 })]);
  let secret = null;
  if (await qr.isVisible()) {
    secret = (await p.locator('code').first().textContent()).trim();
    await p.locator('input[autocomplete="one-time-code"]').fill(generateSync({ secret }));
    await p.getByRole('button', { name: 'Turn on two-step verification' }).click();
    await p.getByLabel('I have saved my recovery codes').check();
    await p.getByRole('button', { name: 'Continue' }).click();
    await p.waitForURL((u) => !u.pathname.startsWith('/login'));
  }
  const pin = p.getByRole('dialog', { name: 'Set your session PIN' });
  if (await pin.waitFor({ timeout: 8_000 }).then(() => true, () => false)) {
    await p.getByRole('textbox', { name: 'Session PIN' }).fill('482915');
    await p.getByRole('button', { name: 'Set session PIN' }).click();
    await expect(p.getByRole('dialog')).toHaveCount(0);
  }
  return { ctx, p, secret, userId: user.userId };
}

async function stepUpIfAsked(p, secret) {
  const dialog = p.getByRole('dialog', { name: "Confirm it's you" });
  if (await dialog.waitFor({ timeout: 5_000 }).then(() => true, () => false)) {
    await dialog.getByLabel('Password').fill(PASSWORD);
    await dialog.getByLabel('Authenticator code or recovery code').fill(generateSync({ secret }));
    await dialog.getByRole('button', { name: 'Confirm' }).click();
  }
}

test.beforeAll(async () => {
  if (!PASSWORD) throw new Error('SEED_USER_PASSWORD must be set in backend/.env');
  patient = await db.patient.findFirstOrThrow({
    where: { user: { email: 'e2e.patient@test.mv' } },
    select: { id: true, userId: true, fullName: true, uniquePatientId: true, phone: true, dob: true },
  });
  doctor = await db.doctor.findFirstOrThrow({ where: { user: { email: 'e2e.doctor@test.mv' } }, select: { id: true, fullName: true, hospitalId: true, specialization: true } });
  expect(await db.user.count({ where: { email: { in: ['e2e.reception@test.mv', 'e2e.nurse@test.mv', 'e2e.billing@test.mv'] } } }), 'run node backend/scripts/e2e-seed.js first').toBe(3);
  // The patient lets the hospital's care team (nurses, billing) see their records for this run.
  hospitalGrant = await db.consentGrant.create({
    data: {
      patientId: patient.id,
      granteeHospitalId: doctor.hospitalId,
      categories: ['DEMOGRAPHICS', 'ENCOUNTERS', 'BILLING'],
      purpose: 'TREATMENT',
      validUntil: new Date(Date.now() + 3_600_000),
      grantedBy: patient.userId,
    },
  });
  await db.consentEvent.create({ data: { grantId: hospitalGrant.id, patientId: patient.id, type: 'GRANTED', actorUserId: patient.userId, details: { source: 'e2e' } } });
});

test.afterAll(async () => {
  if (hospitalGrant) {
    await db.consentGrant.update({ where: { id: hospitalGrant.id }, data: { revokedAt: new Date(), revokedBy: patient.userId, revokeReason: 'e2e done' } });
    await db.consentEvent.create({ data: { grantId: hospitalGrant.id, patientId: patient.id, type: 'REVOKED', actorUserId: patient.userId, details: { source: 'e2e' } } });
  }
  await db.$disconnect();
});

test('reception: a walk-in registration warns about the existing record, then books the walk-in', async ({ browser }) => {
  test.setTimeout(180_000);
  const { ctx, p } = await staffSignIn(browser, 'e2e.reception@test.mv');
  await p.goto('/hospital/dashboard/');
  await p.getByRole('button', { name: 'Appointments' }).first().click();
  await p.getByRole('button', { name: 'Walk-in Appointment' }).click();
  await p.getByRole('button', { name: 'New patient? Register them' }).click();
  // The same person again, as reception would type them in.
  await p.getByLabel('Full name').fill(patient.fullName);
  await p.getByLabel('Phone').fill(patient.phone);
  await p.getByLabel('Date of birth').fill(patient.dob.toISOString().slice(0, 10));
  const before = await db.patient.count();
  await p.getByRole('button', { name: 'Register', exact: true }).click();
  const warning = p.getByRole('alert').filter({ hasText: 'Possible existing records — check with the patient:' });
  await expect(warning).toContainText(`${patient.fullName} · ${patient.uniquePatientId} · same phone and date of birth`);
  await axe(p, 'walk-in duplicate warning');
  expect(await db.patient.count()).toBe(before); // nothing was created
  await warning.locator('div').filter({ hasText: patient.uniquePatientId }).getByRole('button', { name: 'Use this' }).click();
  await expect(p.locator('#walkin-patient')).toHaveValue(patient.uniquePatientId);

  // Two days ahead at a minute no slot uses, so reruns never collide.
  const date = new Date(stamp + 2 * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const time = `${String(6 + (stamp % 14)).padStart(2, '0')}:${String(1 + (Math.floor(stamp / 1000) % 28) * 2).padStart(2, '0')}`;
  await p.getByLabel('Doctor *').selectOption(doctor.id);
  await p.getByLabel('Date *').fill(date);
  await p.getByLabel('Time *').fill(time);
  const t0 = new Date();
  await p.getByRole('button', { name: 'Book Walk-in' }).click();
  await expect(p.getByText('Walk-in appointment created')).toBeVisible();
  const appt = await db.appointment.findFirstOrThrow({
    where: { patientId: patient.id, doctorId: doctor.id, status: 'walk_in', createdAt: { gte: t0 } },
    select: { hospitalId: true, tokenNumber: true },
  });
  expect(appt.hospitalId).toBe(doctor.hospitalId);
  expect(appt.tokenNumber).toBeGreaterThan(0);
  await ctx.close();
});

test('nurse: vitals recorded outside an encounter, out-of-range values refused per field', async ({ browser }) => {
  test.setTimeout(150_000);
  const { ctx, p, userId } = await staffSignIn(browser, 'e2e.nurse@test.mv');
  await p.goto('/hospital/vitals/');
  await p.getByLabel('MediVault ID, phone or name').fill(patient.uniquePatientId);
  await p.getByRole('button', { name: 'Search' }).click();
  await p.getByRole('button', { name: `Record vitals for ${patient.fullName}` }).click();
  await expect(p.getByRole('heading', { name: `Vitals for ${patient.fullName} (${patient.uniquePatientId})` })).toBeVisible();
  await axe(p, 'nurse vitals form');

  await p.getByLabel(/^Pulse/).fill('400');
  await p.getByRole('button', { name: 'Record vitals', exact: true }).click();
  await expect(p.getByRole('alert').first()).toBeVisible();
  const t0 = new Date();
  await p.getByLabel(/^Pulse/).fill('84');
  await p.getByLabel(/^SpO/).fill('97');
  await p.getByRole('button', { name: 'Record vitals', exact: true }).click();
  await expect(p.getByRole('status')).toHaveText(`2 readings recorded for ${patient.fullName}`);
  await expect(p.getByRole('table', { name: `Recent vitals for ${patient.fullName}` })).toContainText('84');
  const rows = await db.clinicalObservation.findMany({
    where: { patientId: patient.id, enteredBy: userId, createdAt: { gte: t0 } },
    select: { code: true, valueNumeric: true },
  });
  expect(rows.map((r) => [r.code, Number(r.valueNumeric)]).sort()).toEqual([['59408-5', 97], ['8867-4', 84]]);
  await ctx.close();
});

test('billing: creates an invoice and settles it with a reconciled cash receipt', async ({ browser }) => {
  test.setTimeout(150_000);
  const { ctx, p, userId } = await staffSignIn(browser, 'e2e.billing@test.mv');
  await p.goto('/hospital/billing/');
  await p.getByRole('button', { name: 'Create Invoice' }).first().click();
  const modal = p.getByRole('dialog', { name: 'Create Invoice' });
  await modal.getByLabel('Patient MediVault ID').fill(patient.uniquePatientId);
  await modal.getByPlaceholder('e.g. Consultation').fill('Consultation');
  await modal.getByPlaceholder('0.00').fill('500');
  await expect(modal).toContainText('590'); // ₹500 + 18 % GST, previewed
  await axe(p, 'create invoice');
  const t0 = new Date();
  await modal.getByRole('button', { name: 'Create Invoice' }).click();
  await expect(p.getByText('Invoice created.')).toBeVisible();
  const inv = await db.invoice.findFirstOrThrow({
    where: { patientId: patient.id, createdAt: { gte: t0 } },
    select: { id: true, invoiceNumber: true, status: true, totalPaise: true },
  });
  expect(inv).toMatchObject({ status: 'sent', totalPaise: 59000 });

  await p.getByRole('row').filter({ hasText: inv.invoiceNumber }).getByRole('button', { name: 'Record payment' }).click();
  const pay = p.getByRole('dialog', { name: `Record payment · ${inv.invoiceNumber}` });
  await pay.getByLabel('Method').selectOption('cash');
  await pay.getByLabel('Reference').fill(`RB-${stamp}`);
  await pay.getByRole('button', { name: 'Record payment' }).click();
  await expect(p.getByText('Payment recorded.')).toBeVisible();
  expect(await db.invoice.findUniqueOrThrow({ where: { id: inv.id }, select: { status: true } })).toEqual({ status: 'paid' });
  const payment = await db.invoicePayment.findFirstOrThrow({ where: { invoiceId: inv.id }, select: { amountPaise: true, method: true, status: true, reference: true, recordedBy: true } });
  expect(payment).toEqual({ amountPaise: 59000, method: 'cash', status: 'captured', reference: `RB-${stamp}`, recordedBy: userId });
  await ctx.close();
});

test('break-glass: the doctor opens emergency access and the hospital administrator reviews it', async ({ browser }) => {
  test.setTimeout(240_000);
  const reason = `Unconscious on arrival, allergy history needed (e2e ${stamp})`;
  const doc = await staffSignIn(browser, 'e2e.doctor@test.mv');
  await doc.p.goto('/hospital/break-glass/');
  await doc.p.getByLabel('Patient ID or MRN').fill(patient.id);
  await doc.p.getByLabel('Reason').selectOption('PATIENT_UNCONSCIOUS');
  await doc.p.getByLabel(/What is the emergency/).fill(reason);
  await doc.p.getByRole('button', { name: 'Open emergency access' }).click();
  await expect(doc.p.getByRole('alert').filter({ hasText: 'EMERGENCY ACCESS' })).toBeVisible();
  await doc.p.getByRole('button', { name: 'End now' }).click();
  await expect(doc.p.getByRole('alert').filter({ hasText: 'EMERGENCY ACCESS' })).toHaveCount(0);
  await doc.ctx.close();
  const session = await db.breakGlassSession.findFirstOrThrow({ where: { patientId: patient.id, reasonText: reason }, select: { id: true, reviewedAt: true } });
  expect(session.reviewedAt).toBeNull();

  const admin = await staffSignIn(browser, 'e2e.hadmin@test.mv');
  await admin.p.goto('/hospital/break-glass/');
  await expect(admin.p.getByRole('heading', { name: 'Emergency access reviews' })).toBeVisible();
  const item = admin.p.getByRole('listitem').filter({ hasText: reason });
  await expect(item).toContainText(`${patient.fullName} (${patient.uniquePatientId})`);
  await axe(admin.p, 'break-glass review queue');
  await expect(item.getByRole('button', { name: 'Justified', exact: true })).toBeDisabled(); // notes are required
  await item.getByPlaceholder('Review notes (required)').fill('Confirmed with the emergency team: patient unconscious, allergy check needed.');
  await item.getByRole('button', { name: 'Justified', exact: true }).click();
  await stepUpIfAsked(admin.p, admin.secret);
  await expect(admin.p.getByText('Review recorded')).toBeVisible();
  await expect(admin.p.getByRole('listitem').filter({ hasText: reason })).toHaveCount(0);
  const reviewed = await db.breakGlassSession.findUniqueOrThrow({ where: { id: session.id }, select: { reviewedAt: true, reviewedBy: true, reviewOutcome: true } });
  expect(reviewed).toMatchObject({ reviewedBy: admin.userId, reviewOutcome: 'JUSTIFIED' });
  expect(reviewed.reviewedAt).toBeTruthy();
  // The access itself is in the audit with its basis.
  expect(await db.accessAudit.count({ where: { patientId: patient.id, breakGlassId: session.id, basis: 'BREAK_GLASS' } })).toBeGreaterThan(0);
  await admin.ctx.close();
});

test('the hospital journey screens have 0 serious/critical axe violations', () => {
  expect(axeFindings).toEqual([]);
});
