// Staff sign-in for the E2E specs (DECISIONS 2026-11-25): password, then — on a device the account has
// not used — the 6-digit code e-mailed to it, read here from the dev stack's Mailpit. Step-up ("Confirm
// it's you") asks for the password again.
import { expect } from '@playwright/test';

const MAIL = process.env.E2E_MAILPIT || 'http://127.0.0.1:8025';

/** The newest one-time code e-mailed to `address` after `after` (Mailpit). */
export async function mailedCode(address, after) {
  const to = address.toLowerCase();
  for (let i = 0; i < 60; i++) {
    const list = await (await fetch(`${MAIL}/api/v1/messages?limit=50`)).json();
    const m = list.messages.find((x) => x.To.some((t) => t.Address.toLowerCase() === to) && new Date(x.Created) >= after);
    if (m) {
      const full = await (await fetch(`${MAIL}/api/v1/message/${m.ID}`)).json();
      const code = (full.HTML || '').match(/>(\d{6})</) || (full.Text || '').match(/\b(\d{6})\b/);
      if (code) return code[1];
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`no sign-in code e-mailed to ${address}`);
}

/**
 * After "Sign in" was clicked: enters the e-mailed code if this browser is new for the account, then
 * waits until the page leaves the sign-in screen. `startedAt` is when the sign-in was submitted.
 */
export async function confirmNewDevice(page, email, startedAt) {
  const codeBox = page.getByRole('textbox', { name: 'One-time code' });
  await Promise.race([
    codeBox.waitFor({ timeout: 30_000 }),
    page.waitForURL((u) => !/^\/(login|admin\/login|hospital\/login)/.test(u.pathname), { timeout: 30_000 }),
  ]);
  if (await codeBox.isVisible()) {
    await codeBox.fill(await mailedCode(email, startedAt));
    await page.getByRole('button', { name: 'Verify' }).click();
  }
  await page.waitForURL((u) => !/^\/(login|admin\/login|hospital\/login)/.test(u.pathname));
}

/** Sets the session PIN when the app asks for one (staff, first sign-in). */
export async function setSessionPinIfAsked(page, pin = '482915') {
  const dialog = page.getByRole('dialog', { name: 'Set your session PIN' });
  if (await dialog.waitFor({ timeout: 8_000 }).then(() => true, () => false)) {
    await page.getByRole('textbox', { name: 'Session PIN' }).fill(pin);
    await page.getByRole('button', { name: 'Set session PIN' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  }
}

/** Signs a staff member in on `page` (staff sign-in page), through the device code and session PIN. */
export async function staffSignInOn(page, email, password) {
  await page.goto('/login/?as=staff');
  await page.getByRole('button', { name: 'Doctor & hospital staff' }).click();
  await page.fill('#mv-identifier', email);
  await page.fill('#mv-secret', password);
  const startedAt = new Date(Date.now() - 1_000);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await confirmNewDevice(page, email, startedAt);
  await setSessionPinIfAsked(page);
}

/**
 * Step-up if the server asks for it. `done` (optional) is what success shows: when it appears first,
 * no step-up was needed — waiting the full 5 s for the dialog would let a toast expire.
 */
export async function stepUpIfAsked(page, password, done) {
  const dialog = page.getByRole('dialog', { name: "Confirm it's you" });
  const first = await Promise.race([
    dialog.waitFor({ timeout: 5_000 }).then(() => 'dialog', () => 'none'),
    ...(done ? [done.waitFor({ timeout: 5_000 }).then(() => 'done', () => 'none')] : []),
  ]);
  if (first === 'dialog') {
    await dialog.getByLabel(/^(Password|PIN)$/).fill(password);
    await dialog.getByRole('button', { name: 'Confirm' }).click();
  }
  return first;
}

/** Clicks "Sign in" on the staff form already filled in, then confirms the device if asked. */
export async function submitSignIn(page, email) {
  const startedAt = new Date(Date.now() - 1_000);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await confirmNewDevice(page, email, startedAt);
}
