// Doctor sign-up path (bug report 2026-10-06): the "Doctor" buttons on the home page and in the
// guest sidebar opened /register?role=doctor, which only creates patient accounts. Doctors are
// invited by their hospital (B-01); the buttons now explain that and lead to staff sign-in.
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

test('the home page Doctor card explains invitation-based accounts, not patient sign-up', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: /^Doctor\b/ }).first().click();
  await page.waitForURL('**/register/doctor/**');
  await expect(page.getByRole('heading', { name: 'Joining as a doctor' })).toBeVisible();
  await expect(page.getByText('Create your patient account')).toHaveCount(0);
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  expect(r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id)).toEqual([]);
  await page.getByRole('link', { name: 'I have been invited — sign in' }).click();
  await page.waitForURL('**/login/?as=staff');
  await expect(page.getByText('Staff and doctor accounts are created by invitation from your hospital.')).toBeVisible();
});

test('an old /register?role=doctor link lands on the explanation', async ({ page }) => {
  await page.goto('/register/?role=doctor');
  await page.waitForURL('**/register/doctor/**');
  await expect(page.getByRole('heading', { name: 'Joining as a doctor' })).toBeVisible();
  // Patient registration is unchanged.
  await page.goto('/register/?role=patient');
  await expect(page.getByRole('heading', { name: 'Create your patient account' })).toBeVisible();
});
