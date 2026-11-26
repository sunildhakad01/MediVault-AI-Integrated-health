// The platform admin's own dialogs (audit-log detail, doctor and hospital
// details), now on Radix through ModalShell: each is a dialog named by its heading, focus moves
// in and stays in, Escape closes it, focus returns to the button that opened it, and the open
// dialog passes axe. Needs: dev stack up and `node backend/scripts/e2e-seed.js`.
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

/** Leave the admin as e2e-seed does (no session PIN), before and after. */
async function resetAdmin() {
  const u = await db.user.findFirstOrThrow({ where: { email: 'e2e.admin@test.mv' }, select: { userId: true } });
  await db.mfaFactor.updateMany({ where: { userId: u.userId, disabledAt: null }, data: { disabledAt: new Date() } });
  await db.recoveryCode.updateMany({ where: { userId: u.userId, usedAt: null }, data: { usedAt: new Date() } });
  await db.user.update({ where: { userId: u.userId }, data: { sessionPinHash: null } });
}

test.beforeAll(resetAdmin);
test.afterAll(async () => {
  await resetAdmin();
  await db.$disconnect();
});

async function signIn(page) {
  await page.goto('/login/?as=staff');
  await page.getByRole('button', { name: 'Doctor & hospital staff' }).click();
  await page.fill('#mv-identifier', 'e2e.admin@test.mv');
  await page.fill('#mv-secret', PASSWORD);
  await submitSignIn(page, 'e2e.admin@test.mv');
  await page.waitForURL((u) => !u.pathname.startsWith('/login'));
  const pin = page.getByRole('dialog', { name: 'Set your session PIN' });
  if (await pin.waitFor({ timeout: 8_000 }).then(() => true, () => false)) {
    await page.getByRole('textbox', { name: 'Session PIN' }).fill('482915');
    await page.getByRole('button', { name: 'Set session PIN' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  }
}

const axeFindings = [];

/** Opens a dialog from `opener` and checks name, focus, axe, Escape and focus return. */
async function checkDialog(page, opener, name) {
  await opener.scrollIntoViewIfNeeded();
  await opener.click();
  const dialog = page.getByRole('dialog', { name });
  await expect(dialog).toBeVisible();
  await expect.poll(() => dialog.evaluate((d) => d.contains(document.activeElement))).toBe(true);
  for (let i = 0; i < 4; i += 1) {
    await page.keyboard.press('Tab');
    expect(await dialog.evaluate((d) => d.contains(document.activeElement))).toBe(true);
  }
  const r = await new AxeBuilder({ page }).include('[role="dialog"]').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  const serious = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  for (const v of serious) axeFindings.push(`${name}: ${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect.poll(() => opener.evaluate((b) => b === document.activeElement)).toBe(true);
}

test('platform admin dialogs: named, focus kept inside and returned, Escape closes, axe clean', async ({ page }) => {
  test.slow();
  await signIn(page);

  // The team dialog (/admin/team/, "Add Admin") is for super admins only; the seeded admin is not one.
  await page.goto('/admin/audit-logs/');
  await checkDialog(page, page.getByRole('button', { name: 'View', exact: true }).first(), 'Audit Log Detail');

  await page.goto('/admin/doctors/');
  await checkDialog(page, page.getByRole('button', { name: 'View', exact: true }).first(), /Doctor Details/);

  await page.goto('/admin/hospitals/');
  await checkDialog(page, page.getByRole('button', { name: 'View', exact: true }).first(), /Hospital Details/);

  // /admin/appointments/ shows summary counts only (appointments are per hospital), so its
  // details dialog has no row to open it from.

  // Every dialog's serious / critical axe findings, reported together.
  expect(axeFindings).toEqual([]);
});
