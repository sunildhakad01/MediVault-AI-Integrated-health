// Doctor self-registration form (/doctor/register, individual practice). N-83: "Available for home
// visits" must tick when its drawn box is clicked, not only its text (the box and the label both
// toggled the value, cancelling out). Also: the form passes axe, and its back button has a name.
// Nothing is submitted. Needs: dev stack up and `node backend/scripts/e2e-seed.js`.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';
import { submitSignIn } from './staff-auth.mjs';
import AxeBuilder from '@axe-core/playwright';

const require = createRequire(import.meta.url);
require('dotenv').config({ path: fileURLToPath(new URL('../backend/.env', import.meta.url)), quiet: true });
const backendRequire = createRequire(new URL('../backend/package.json', import.meta.url));
const { PrismaClient } = backendRequire('@prisma/client');

const PASSWORD = process.env.SEED_USER_PASSWORD;
const db = new PrismaClient({ datasources: { db: { url: process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL } } });

/** The doctor as e2e-seed leaves them (no session PIN): before, whichever spec ran
 *  earlier, and after, for the specs that enrol them through the UI (teleconsult). */
async function resetDoctor() {
  const doctor = await db.user.findFirstOrThrow({ where: { email: 'e2e.doctor@test.mv' }, select: { userId: true } });
  await db.mfaFactor.updateMany({ where: { userId: doctor.userId, disabledAt: null }, data: { disabledAt: new Date() } });
  await db.recoveryCode.updateMany({ where: { userId: doctor.userId, usedAt: null }, data: { usedAt: new Date() } });
  await db.user.update({ where: { userId: doctor.userId }, data: { sessionPinHash: null } });
}

test.beforeAll(resetDoctor);
test.afterAll(async () => {
  await resetDoctor();
  await db.$disconnect();
});

test('individual registration: the home-visits box ticks from the box or its text; axe clean', async ({ page }) => {

  await page.goto('/login/?as=staff');
  await page.getByRole('button', { name: 'Doctor & hospital staff' }).click();
  await page.fill('#mv-identifier', 'e2e.doctor@test.mv');
  await page.fill('#mv-secret', PASSWORD);
  await submitSignIn(page, 'e2e.doctor@test.mv');
  await page.waitForURL('**/doctor/dashboard/**');
  await page.getByRole('textbox', { name: 'Session PIN' }).fill('482915');
  await page.getByRole('button', { name: 'Set session PIN' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await page.goto('/doctor/register/');
  // Hospital doctors are invited (B-01): that card explains, it is not a choice.
  await expect(page.getByRole('note').filter({ hasText: 'Hospital-Attached' })).toBeVisible();
  await page.getByRole('button', { name: /Individual Practice/ }).click();
  await expect(page.getByRole('heading', { name: 'Individual Doctor Registration' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Back to registration type' })).toBeVisible();

  await page.getByRole('radio', { name: 'Freelancer' }).check({ force: true });
  const homeVisits = page.getByRole('checkbox', { name: 'Available for home visits' });
  await expect(homeVisits).not.toBeChecked();
  // The drawn box: decoration in front of the real (visually hidden) checkbox.
  const box = page.locator('label').filter({ hasText: 'Available for home visits' }).locator('div[aria-hidden="true"]');
  await box.click();
  await expect(homeVisits).toBeChecked();
  await box.click();
  await expect(homeVisits).not.toBeChecked();
  await page.getByText('Available for home visits').click();
  await expect(homeVisits).toBeChecked();
  // Keyboard: Space on the focused checkbox.
  await homeVisits.focus();
  await page.keyboard.press('Space');
  await expect(homeVisits).not.toBeChecked();

  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  const serious = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(serious.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`)).toEqual([]);
});
