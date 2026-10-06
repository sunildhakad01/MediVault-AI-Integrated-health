// Phase 8 browser gate (brief §6): the patient identity banner on a clinical route, the
// in-page prescription drawer (never a new tab), consent gating of both, and a consultation
// draft that survives a forced reload and a dropped connection.
// Needs: dev stack up and `node backend/scripts/e2e-seed.js`; signs in on its own.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { test, expect } from '@playwright/test';

const require = createRequire(import.meta.url);
require('dotenv').config({ path: fileURLToPath(new URL('../backend/.env', import.meta.url)), quiet: true });
const backendRequire = createRequire(new URL('../backend/package.json', import.meta.url));
const { PrismaClient } = backendRequire('@prisma/client');
const { generateSync } = require('otplib');

const PASSWORD = process.env.SEED_USER_PASSWORD;
// Fixtures span tenants: same connection as backend/scripts/e2e-seed.js.
const db = new PrismaClient({
  datasources: { db: { url: process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL } },
});

let patient;
let doctor;
let ctx;
let page;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }) => {
  if (!PASSWORD) throw new Error('SEED_USER_PASSWORD must be set in backend/.env');
  patient = await db.patient.findFirstOrThrow({
    where: { user: { email: 'e2e.patient@test.mv' } },
    select: { id: true, fullName: true, userId: true },
  });
  doctor = await db.doctor.findFirstOrThrow({
    where: { user: { email: 'e2e.doctor@test.mv' } },
    select: { id: true, userId: true },
  });
  await revokeAll('e2e reset');
  // Precondition: allergies never assessed (other specs record them; entries are inactivated, never deleted).
  await db.patientAllergy.updateMany({
    where: { patientId: patient.id, active: true },
    data: { active: false, inactivatedBy: doctor.userId, inactivatedAt: new Date(), inactivatedReason: 'e2e reset' },
  });
  await db.patient.update({
    where: { id: patient.id },
    data: { allergyStatus: 'NOT_YET_ASSESSED', allergyStatusRecordedAt: null, allergyStatusRecordedBy: null },
  });

  // Doctor signs in through the UI, enrolling TOTP afresh (as e2e-seed resets it, so this
  // spec does not depend on run order).
  await db.mfaFactor.updateMany({ where: { userId: doctor.userId, disabledAt: null }, data: { disabledAt: new Date() } });
  await db.recoveryCode.updateMany({ where: { userId: doctor.userId, usedAt: null }, data: { usedAt: new Date() } });
  await db.user.update({ where: { userId: doctor.userId }, data: { sessionPinHash: null } });
  ctx = await browser.newContext();
  page = await ctx.newPage();
  await page.goto('/login/?as=staff');
  await page.getByRole('button', { name: 'Doctor & hospital staff' }).click();
  await page.fill('#mv-identifier', 'e2e.doctor@test.mv');
  await page.fill('#mv-secret', PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByAltText('Authenticator QR code')).toBeVisible();
  const secret = (await page.locator('code').first().textContent()).trim();
  await page.locator('input[autocomplete="one-time-code"]').fill(generateSync({ secret }));
  await page.getByRole('button', { name: 'Turn on two-step verification' }).click();
  await page.getByLabel('I have saved my recovery codes').check();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.waitForURL('**/doctor/dashboard/**');
  await expect(page.getByRole('dialog', { name: 'Set your session PIN' })).toBeVisible();
  await page.getByRole('textbox', { name: 'Session PIN' }).fill('482915');
  await page.getByRole('button', { name: 'Set session PIN' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test.afterAll(async () => {
  await revokeAll('e2e done');
  await ctx?.close();
  await db.$disconnect();
});

/** The patient's consent to the doctor (fixture: grant row + GRANTED event, as the API writes them). */
async function grantConsent() {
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
    data: { grantId: grant.id, patientId: patient.id, type: 'GRANTED', actorUserId: patient.userId, details: { source: 'e2e' } },
  });
  return grant;
}

/** Revokes (never deletes) every live grant from the patient to the doctor. */
async function revokeAll(reason) {
  for (const g of await db.consentGrant.findMany({
    where: { patientId: patient.id, granteeUserId: doctor.userId, revokedAt: null },
    select: { id: true },
  })) {
    await db.consentGrant.update({ where: { id: g.id }, data: { revokedAt: new Date(), revokedBy: patient.userId, revokeReason: reason } });
    await db.consentEvent.create({
      data: { grantId: g.id, patientId: patient.id, type: 'REVOKED', actorUserId: patient.userId, details: { source: 'e2e' } },
    });
  }
}

test('doctor chart: banner only with consent; Rx drawer in-page and pinned to the patient', async () => {
  // No consent: the chart shows an access message and no clinical content.
  await page.goto(`/doctor/patients/${patient.id}/`);
  await expect(page.getByRole('alert').filter({ hasText: 'You do not have access to this patient' })).toBeVisible();
  await expect(page.getByTestId('patient-banner')).toHaveCount(0);

  await grantConsent();
  await page.reload();
  const banner = page.getByTestId('patient-banner');
  await expect(banner).toBeVisible();
  await expect(banner).toContainText(patient.fullName);
  await expect(banner).toContainText(/MRN MV-/);
  await expect(banner).toContainText('Allergies not yet assessed');

  // The banner stays on screen while the chart scrolls.
  await page.mouse.wheel(0, 2000);
  await expect(banner).toBeInViewport();

  // Prescribing opens an in-page drawer that repeats the banner — never a new tab.
  const pagesBefore = ctx.pages().length;
  await page.getByRole('button', { name: `Prescribe for ${patient.fullName}` }).click();
  const drawer = page.getByRole('dialog', { name: `Prescription for ${patient.fullName}` });
  await expect(drawer).toBeVisible();
  await expect(drawer.getByTestId('patient-banner')).toContainText(patient.fullName);
  await expect(drawer.getByRole('button', { name: `Issue prescription for ${patient.fullName}` })).toBeVisible();
  expect(ctx.pages().length).toBe(pagesBefore);
  await page.keyboard.press('Escape');
  await expect(drawer).toHaveCount(0);

  // Revocation takes effect on the next request.
  await revokeAll('e2e revoke check');
  await page.reload();
  await expect(page.getByRole('alert').filter({ hasText: 'You do not have access to this patient' })).toBeVisible();
});

test('consultation draft survives a forced reload and a dropped connection (Gate 8)', async () => {
  await grantConsent();
  // The seed's appointment: in the doctor's own hospital (older runs may have left others).
  const { hospitalId } = await db.doctor.findUniqueOrThrow({ where: { id: doctor.id }, select: { hospitalId: true } });
  const appt = await db.appointment.findFirstOrThrow({
    where: { patientId: patient.id, doctorId: doctor.id, hospitalId },
    orderBy: { createdAt: 'desc' },
    select: { id: true },
  });
  const marker = `E2E finding ${randomBytes(4).toString('hex')}`;
  // The page asks before unloading a dirty form; this test chooses to leave.
  page.on('dialog', (d) => void d.accept());

  await page.goto(`/doctor/consultation/?appointmentId=${appt.id}`);
  await expect(page.getByTestId('patient-banner')).toContainText(patient.fullName);
  const findings = page.getByLabel('Examination Findings');
  await findings.fill(marker);
  await page.waitForTimeout(1_500); // the device copy is written 1 s after the last change

  // 1. Forced reload: the unsaved draft is offered back and restores the text.
  await page.reload();
  await expect(page.getByRole('alert').filter({ hasText: 'Restored unsaved draft from' })).toBeVisible();
  await page.getByRole('button', { name: 'Keep restored draft' }).click();
  await expect(findings).toHaveValue(marker);

  // 2. Network drop: saving is queued on the device, never reported as saved.
  await ctx.setOffline(true);
  await findings.fill(`${marker} — offline addition`);
  await page.getByRole('button', { name: /Save Draft/ }).click();
  await expect(page.getByTestId('save-status')).toContainText('Offline — kept on this device');
  await expect(page.getByTestId('online-banner')).toContainText('You are offline');
  await expect(page.getByTestId('online-banner')).toContainText('1 change is kept on this device');
  // Nothing of this run's text has reached the server (earlier runs' notes may remain).
  const whileOffline = await db.consultationNote.findUnique({ where: { appointmentId: appt.id } });
  expect(whileOffline?.examinationFindings ?? '').not.toContain(marker);

  // 3. Back online: the queued draft is replayed and the indicator reflects the server.
  await ctx.setOffline(false);
  await expect(page.getByTestId('save-status')).toContainText(/^Saved \d+ s ago$/, { timeout: 30_000 });
  await expect(page.getByTestId('online-banner')).toHaveCount(0);
  const saved = await db.consultationNote.findUniqueOrThrow({ where: { appointmentId: appt.id } });
  expect(saved.examinationFindings).toBe(`${marker} — offline addition`);

  // 4. Reload after sync: nothing left to restore.
  await page.reload();
  await expect(findings).toHaveValue(`${marker} — offline addition`);
  await expect(page.getByRole('alert').filter({ hasText: 'Restored unsaved draft from' })).toHaveCount(0);
});
