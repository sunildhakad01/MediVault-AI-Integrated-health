// Phase 3 browser gate (brief §6): sign-in through the real UI, session cookie
// flags, nothing auth-related in localStorage/sessionStorage, legacy keys purged,
// and an expired session renewed in place without losing the page.
// Needs: dev stack up, `node backend/scripts/e2e-seed.js` run first.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';

const require = createRequire(import.meta.url);
require('dotenv').config({ path: fileURLToPath(new URL('../backend/.env', import.meta.url)), quiet: true });
const { generateSync } = require('otplib');

const MAIL = process.env.E2E_MAILPIT || 'http://127.0.0.1:8025';
const PIN = process.env.SEED_USER_PIN;
const PASSWORD = process.env.SEED_USER_PASSWORD;

// The patient's trusted-device cookie from the first test, so later tests do not
// need another OTP (the API caps OTPs at 5 per identifier per hour).
let trustedDevice = null;
// The doctor's recovery codes from the enrolment test (a TOTP code cannot be replayed within 30 s).
let recoveryCodes = [];
// The synthetic patient's id, read from their own session in the first test.
let patientId = null;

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

/** Everything a script on the page can read: storage + non-HttpOnly cookies. */
async function pageVisibleState(page) {
  return page.evaluate(() => ({
    local: Object.entries(localStorage),
    session: Object.entries(sessionStorage),
    cookie: document.cookie,
  }));
}

async function expectNoAuthInWebStorage(page, context) {
  const sid = (await context.cookies()).find((c) => c.name === '__Host-mv_sid');
  expect(sid, 'session cookie present').toBeTruthy();
  const visible = await pageVisibleState(page);
  const all = [...visible.local, ...visible.session];
  expect(all.filter(([k]) => /^mv_|token|jwt|refresh|session|auth/i.test(k)), 'no auth keys in web storage').toEqual([]);
  expect(JSON.stringify(all)).not.toContain(sid.value);
  expect(visible.cookie, 'session cookie is not readable by scripts').not.toContain('__Host-mv_sid');
  return sid;
}

test.beforeAll(() => {
  if (!PIN || !PASSWORD) throw new Error('SEED_USER_PIN / SEED_USER_PASSWORD must be set in backend/.env');
});

test('patient: PIN + new-device OTP; cookie flags; nothing in web storage; legacy keys purged', async ({ page, context }) => {
  await page.goto('/login/');
  // Simulate a browser left over from the JWT era.
  await page.evaluate(() => {
    localStorage.setItem('mv_token', 'legacy-jwt');
    localStorage.setItem('mv_refresh', 'legacy-refresh');
    sessionStorage.setItem('mv_user_id', 'legacy');
  });
  await page.reload();
  expect((await pageVisibleState(page)).local.filter(([k]) => k.startsWith('mv_'))).toEqual([]);

  const t0 = new Date(Date.now() - 2000);
  await page.fill('#mv-identifier', 'e2e.patient@test.mv');
  await page.fill('#mv-secret', PIN);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('This device is new')).toBeVisible();
  await page.locator('input[autocomplete="one-time-code"]').fill(await otpFor('e2e.patient@test.mv', t0));
  await page.getByRole('button', { name: 'Verify' }).click();
  await page.waitForURL('**/patient/dashboard/**');

  const sid = await expectNoAuthInWebStorage(page, context);
  expect(sid.httpOnly).toBe(true);
  expect(sid.secure).toBe(true);
  expect(sid.sameSite).toBe('Lax');
  expect(sid.path).toBe('/');
  expect(sid.domain).not.toMatch(/^\./); // host-only (__Host- prefix)
  trustedDevice = (await context.cookies()).find((c) => c.name === '__Host-mv_dev');
  patientId = (await (await page.request.get('/api/v1/auth/me/')).json()).data.user.patientId;
  expect(patientId).toBeTruthy();
  expect(trustedDevice?.httpOnly).toBe(true);
});

test('expired session is renewed in place without leaving the page', async ({ page, context }) => {
  // Same browser device as the first test: a trusted device signs in without an OTP.
  await context.addCookies([trustedDevice]);
  await page.goto('/login/');
  await page.fill('#mv-identifier', 'e2e.patient@test.mv');
  await page.fill('#mv-secret', PIN);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL('**/patient/dashboard/**');

  // Kill the session server-side (as an idle timeout or admin revoke would).
  const cookies = await context.cookies();
  await context.clearCookies({ name: '__Host-mv_sid' });
  await context.addCookies([{ ...cookies.find((c) => c.name === '__Host-mv_sid'), value: 'revoked-or-expired-session-token' }]);

  // The next API call gets 401 → the re-auth modal opens over the same page.
  const urlBefore = page.url();
  await page.evaluate(() => fetch('/api/v1/auth/me/').then(() => undefined));
  await page.waitForTimeout(31_000); // heartbeat interval: the app notices the dead session
  await expect(page.getByRole('dialog', { name: 'Your session has expired' })).toBeVisible();
  expect(page.url()).toBe(urlBefore);
  await expect(page.locator('#mv-identifier')).toHaveValue('e2e.patient@test.mv');
  await page.fill('#mv-secret', PIN);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(page.url()).toBe(urlBefore);
  await expectNoAuthInWebStorage(page, context);
});

test('doctor: password + mandatory TOTP enrolment + recovery codes + session PIN', async ({ page, context }) => {
  await page.goto('/login/?as=staff');
  await page.getByRole('button', { name: 'Doctor & hospital staff' }).click();
  await page.fill('#mv-identifier', 'e2e.doctor@test.mv');
  await page.fill('#mv-secret', PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();

  await expect(page.getByText('Two-step verification is required for your role')).toBeVisible();
  await expect(page.getByAltText('Authenticator QR code')).toBeVisible();
  const secret = (await page.locator('code').first().textContent()).trim();
  await page.locator('input[autocomplete="one-time-code"]').fill(generateSync({ secret }));
  await page.getByRole('button', { name: 'Turn on two-step verification' }).click();

  await expect(page.getByText('Save these recovery codes')).toBeVisible();
  expect(await page.locator('ul li').count()).toBe(10);
  recoveryCodes = await page.locator('ul li').allTextContents();
  await page.getByLabel('I have saved my recovery codes').check();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.waitForURL('**/doctor/dashboard/**');

  await expect(page.getByRole('dialog', { name: 'Set your session PIN' })).toBeVisible();
  await page.getByRole('textbox', { name: 'Session PIN' }).fill('482915');
  await page.getByRole('button', { name: 'Set session PIN' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await expectNoAuthInWebStorage(page, context);
});

test('break-glass: doctor opens emergency access, red banner, patient sees it in the access log', async ({ browser }) => {
  const doctorContext = await browser.newContext();
  const page = await doctorContext.newPage();
  await page.goto('/login/?as=staff');
  await page.getByRole('button', { name: 'Doctor & hospital staff' }).click();
  await page.fill('#mv-identifier', 'e2e.doctor@test.mv');
  await page.fill('#mv-secret', PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('button', { name: 'Use a recovery code' }).click();
  await page.getByPlaceholder('XXXXX-XXXXX').fill(recoveryCodes[0]);
  await page.getByRole('button', { name: 'Verify' }).click();
  await page.waitForURL('**/doctor/dashboard/**');
  const dismiss = page.getByRole('button', { name: /Later/ });
  if (await dismiss.isVisible().catch(() => false)) await dismiss.click();

  await page.goto('/hospital/break-glass/');
  await page.getByLabel('Patient ID or MRN').fill(patientId);
  await page.getByLabel('Reason').selectOption('PATIENT_UNCONSCIOUS');
  await page.getByLabel(/What is the emergency/).fill('Unconscious on arrival in emergency, need allergy history');
  await page.getByRole('button', { name: 'Open emergency access' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'EMERGENCY ACCESS' })).toBeVisible();
  await page.getByRole('button', { name: 'End now' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'EMERGENCY ACCESS' })).toHaveCount(0);
  await doctorContext.close();

  const patientContext = await browser.newContext();
  await patientContext.addCookies([trustedDevice]);
  const p = await patientContext.newPage();
  await p.goto('/login/');
  await p.fill('#mv-identifier', 'e2e.patient@test.mv');
  await p.fill('#mv-secret', PIN);
  await p.getByRole('button', { name: 'Sign in' }).click();
  await p.waitForURL('**/patient/dashboard/**');
  await p.goto('/patient/access-log/');
  await expect(p.getByText('emergency access').first()).toBeVisible();
  await patientContext.close();
});
