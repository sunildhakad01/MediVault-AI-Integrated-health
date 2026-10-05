// Phase 8 browser gate (brief §6): the patient identity banner on a clinical route, the
// in-page prescription drawer (never a new tab), and consent gating of both.
// Needs: dev stack up and `node backend/scripts/e2e-seed.js`; signs in on its own.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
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

test.afterAll(async () => {
  await db.$disconnect();
});

test('doctor chart: banner only with consent; Rx drawer in-page and pinned to the patient', async ({ browser }) => {
  if (!PASSWORD) throw new Error('SEED_USER_PASSWORD must be set in backend/.env');
  const patient = await db.patient.findFirstOrThrow({
    where: { user: { email: 'e2e.patient@test.mv' } },
    select: { id: true, fullName: true, userId: true },
  });
  const doctor = await db.doctor.findFirstOrThrow({ where: { user: { email: 'e2e.doctor@test.mv' } }, select: { id: true, userId: true } });
  // Start from no live consent between them (synthetic e2e data only; revoked, never deleted).
  for (const g of await db.consentGrant.findMany({
    where: { patientId: patient.id, granteeUserId: doctor.userId, revokedAt: null },
    select: { id: true },
  })) {
    await db.consentGrant.update({ where: { id: g.id }, data: { revokedAt: new Date(), revokedBy: patient.userId, revokeReason: 'e2e reset' } });
    await db.consentEvent.create({ data: { grantId: g.id, patientId: patient.id, type: 'REVOKED', actorUserId: patient.userId, details: { source: 'e2e' } } });
  }

  // Doctor signs in through the UI, enrolling TOTP afresh (as e2e-seed resets it, so this
  // spec does not depend on run order).
  await db.mfaFactor.updateMany({ where: { userId: doctor.userId, disabledAt: null }, data: { disabledAt: new Date() } });
  await db.recoveryCode.updateMany({ where: { userId: doctor.userId, usedAt: null }, data: { usedAt: new Date() } });
  await db.user.update({ where: { userId: doctor.userId }, data: { sessionPinHash: null } });
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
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

  // No consent: the chart shows an access message and no clinical content.
  await page.goto(`/doctor/patients/${patient.id}/`);
  await expect(page.getByRole('alert').filter({ hasText: 'You do not have access to this patient' })).toBeVisible();
  await expect(page.getByTestId('patient-banner')).toHaveCount(0);

  // The patient grants consent (fixture: the grant row plus its GRANTED event, as the
  // consent API writes them — history stays append-only).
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
  await db.consentGrant.update({ where: { id: grant.id }, data: { revokedAt: new Date(), revokedBy: patient.userId, revokeReason: 'e2e done' } });
  await db.consentEvent.create({
    data: { grantId: grant.id, patientId: patient.id, type: 'REVOKED', actorUserId: patient.userId, details: { source: 'e2e' } },
  });
  await page.reload();
  await expect(page.getByRole('alert').filter({ hasText: 'You do not have access to this patient' })).toBeVisible();
  await ctx.close();
});
