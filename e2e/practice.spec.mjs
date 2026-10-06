// Phase 10 task 10.P (decision 2026-10-06): an independent (solo) doctor registers their
// practice from the public "Joining as a doctor" page → the invitation e-mail arrives →
// they create their account and authenticator → "My practice" says it is under review →
// a platform administrator approves it in the admin console → the practice is verified and
// the owner adds a receptionist (fresh step-up). axe on every new screen.
// Needs: dev stack up (API, worker, web, Mailpit) and `node backend/scripts/e2e-seed.js`.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const require = createRequire(import.meta.url);
require('dotenv').config({ path: fileURLToPath(new URL('../backend/.env', import.meta.url)), quiet: true });
const backendRequire = createRequire(new URL('../backend/package.json', import.meta.url));
const { PrismaClient } = backendRequire('@prisma/client');
const { generateSync } = require('otplib');

const MAIL = process.env.E2E_MAILPIT || 'http://127.0.0.1:8025';
const PASSWORD = process.env.SEED_USER_PASSWORD;
const db = new PrismaClient({ datasources: { db: { url: process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL } } });

const tag = Date.now().toString(36);
const email = `e2e.solo.${tag}@test.mv`;
const practiceName = `E2E Solo Clinic ${tag}`;
const mobile = () => `+9197${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
const axeFindings = [];

let ctx;
let page;
let ownerSecret;
let adminSecret;

test.describe.configure({ mode: 'serial' });

async function axe(p, label) {
  const r = await new AxeBuilder({ page: p }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  for (const v of r.violations.filter((x) => x.impact === 'serious' || x.impact === 'critical'))
    axeFindings.push(`${label}: ${v.id} (${v.nodes.length}) ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`);
}

async function inviteLinkFor(address) {
  for (let i = 0; i < 60; i++) {
    const list = await (await fetch(`${MAIL}/api/v1/messages?limit=50`)).json();
    const m = list.messages.find((x) => x.To.some((t) => t.Address.toLowerCase() === address));
    if (m) {
      const full = await (await fetch(`${MAIL}/api/v1/message/${m.ID}`)).json();
      const link = `${full.HTML || ''} ${full.Text || ''}`.match(/https?:\/\/[^\s"'<>]+\/invite\/accept#token=[\w-]+/);
      if (link) return new URL(link[0]);
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`no invitation delivered to ${address}`);
}

async function enrolAuthenticator(p) {
  await expect(p.getByAltText('Authenticator QR code')).toBeVisible();
  const secret = (await p.locator('code').first().textContent()).trim();
  await p.locator('input[autocomplete="one-time-code"]').fill(generateSync({ secret }));
  await p.getByRole('button', { name: 'Turn on two-step verification' }).click();
  await p.getByLabel('I have saved my recovery codes').check();
  await p.getByRole('button', { name: 'Continue' }).click();
  return secret;
}

async function setSessionPin(p) {
  const pin = p.getByRole('dialog', { name: 'Set your session PIN' });
  if (await pin.waitFor({ timeout: 8_000 }).then(() => true, () => false)) {
    await p.getByRole('textbox', { name: 'Session PIN' }).fill('482915');
    await p.getByRole('button', { name: 'Set session PIN' }).click();
    await expect(p.getByRole('dialog')).toHaveCount(0);
  }
}

async function stepUpIfAsked(p, secret) {
  const dialog = p.getByRole('dialog', { name: "Confirm it's you" });
  if (await dialog.isVisible({ timeout: 3000 }).catch(() => false)) {
    await dialog.getByLabel('Password').fill(PASSWORD);
    await dialog.getByLabel('Authenticator code or recovery code').fill(generateSync({ secret }));
    await dialog.getByRole('button', { name: 'Confirm' }).click();
  }
}

test.beforeAll(async ({ browser }) => {
  if (!PASSWORD) throw new Error('SEED_USER_PASSWORD must be set in backend/.env');
  ctx = await browser.newContext();
  page = await ctx.newPage();
});

test.afterAll(async () => {
  // Leave the seeded admin as e2e-seed does (no TOTP, no session PIN) for specs that enrol it.
  const admin = await db.user.findFirst({ where: { email: 'e2e.admin@test.mv' }, select: { userId: true } });
  if (admin && adminSecret) {
    await db.mfaFactor.updateMany({ where: { userId: admin.userId, disabledAt: null }, data: { disabledAt: new Date() } });
    await db.recoveryCode.updateMany({ where: { userId: admin.userId, usedAt: null }, data: { usedAt: new Date() } });
    await db.user.update({ where: { userId: admin.userId }, data: { sessionPinHash: null } });
  }
  await ctx?.close();
  await db.$disconnect();
  expect(axeFindings, axeFindings.join('\n')).toEqual([]);
});

test('a solo doctor registers their practice from the public doctor page', async () => {
  await page.goto('/register/doctor/');
  await axe(page, 'register/doctor');
  await page.getByRole('link', { name: 'Register my independent practice' }).click();
  await page.waitForURL('**/register/practice/**');
  await expect(page.getByRole('heading', { name: 'Register your independent practice' })).toBeVisible();
  await axe(page, 'register/practice');

  // Validation is shown in place before anything is sent.
  await page.getByRole('button', { name: 'Apply for verification' }).click();
  await expect(page.getByText('Confirm the declaration to apply')).toBeVisible();
  await axe(page, 'register/practice errors');

  await page.getByLabel(/^Full name/).fill(`Dr E2E Solo ${tag}`);
  await page.getByLabel(/^E-mail/).fill(email);
  await page.getByLabel(/^Mobile/).fill(mobile());
  await page.getByLabel(/^Medical council/).selectOption('Madhya Pradesh Medical Council');
  await page.getByLabel(/^Council registration number/).fill(`MPMC-${tag}`);
  await page.getByLabel(/^Qualification/).selectOption('MBBS');
  await page.getByLabel(/^Specialty/).fill('General Medicine');
  await page.getByLabel(/^Years of experience/).fill('8');
  await page.getByLabel(/^Consultation fee/).fill('400');
  await page.getByLabel(/^Practice name/).fill(practiceName);
  await page.getByLabel(/^Address\b/).first().fill('12 Residency Road');
  await page.getByLabel(/^City/).fill('Indore');
  await page.getByLabel(/^State/).selectOption('Madhya Pradesh');
  await page.getByLabel(/^PIN code/).fill('452001');
  await page.getByLabel(/^Practice phone/).fill(mobile());
  await page.getByRole('checkbox', { name: /I confirm these details are correct/ }).check();
  await page.getByRole('button', { name: 'Apply for verification' }).click();

  await expect(page.getByRole('heading', { name: 'Application received' })).toBeVisible();
  await axe(page, 'register/practice done');
  const practice = await db.hospital.findFirstOrThrow({ where: { name: practiceName } });
  expect(practice).toMatchObject({ kind: 'INDEPENDENT_PRACTICE', status: 'pending' });
  expect(await db.doctor.findUniqueOrThrow({ where: { id: practice.ownerDoctorId } })).toMatchObject({
    status: 'pending_admin',
    hospitalId: practice.id,
  });
});

test('the invitation sets up the account; My Practice shows the application under review', async () => {
  test.setTimeout(120_000);
  const link = await inviteLinkFor(email);
  await page.goto(`${link.pathname}${link.hash}`);
  await expect(page.getByText(`Account email: ${email}`)).toBeVisible();
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByLabel('Repeat password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create my account' }).click();
  ownerSecret = await enrolAuthenticator(page);
  await page.waitForURL('**/doctor/dashboard/**');
  await setSessionPin(page);

  await page.getByRole('button', { name: 'My Practice' }).or(page.getByRole('link', { name: 'My Practice' })).first().click();
  await page.waitForURL('**/doctor/practice/**');
  await expect(page.getByRole('heading', { name: 'My practice' })).toBeVisible();
  await expect(page.getByText(/Under review/)).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Staff' })).toHaveCount(0);
  await axe(page, 'doctor/practice pending');
});

test('a platform administrator approves the practice, which verifies its doctor', async ({ browser }) => {
  test.setTimeout(120_000);
  const adminCtx = await browser.newContext();
  const admin = await adminCtx.newPage();
  await admin.goto('/login/?as=staff');
  await admin.getByRole('button', { name: 'Doctor & hospital staff' }).click();
  await admin.fill('#mv-identifier', 'e2e.admin@test.mv');
  await admin.fill('#mv-secret', PASSWORD);
  await admin.getByRole('button', { name: 'Sign in' }).click();
  adminSecret = await enrolAuthenticator(admin);
  await admin.waitForURL((u) => !u.pathname.startsWith('/login'));
  await setSessionPin(admin);
  await admin.goto('/admin/hospitals/');
  const row = admin.getByRole('row').filter({ hasText: practiceName });
  await expect(row.getByText('Independent practice · approving also verifies the doctor')).toBeVisible();
  await axe(admin, 'admin/hospitals with a practice');
  await row.getByRole('button', { name: 'Approve' }).click();
  await admin.getByRole('dialog').getByRole('button', { name: 'Approve' }).click();
  await stepUpIfAsked(admin, adminSecret);
  await expect(row.getByText('Approved', { exact: true })).toBeVisible();
  await adminCtx.close();

  const practice = await db.hospital.findFirstOrThrow({ where: { name: practiceName } });
  expect(practice.status).toBe('approved');
  expect(await db.doctor.findUniqueOrThrow({ where: { id: practice.ownerDoctorId } })).toMatchObject({
    status: 'approved',
    isActive: true,
  });
});

test('the verified owner adds a receptionist to their practice (step-up)', async () => {
  test.setTimeout(120_000);
  await page.goto('/doctor/practice/');
  await expect(page.getByText('Verified — your practice is active.')).toBeVisible();
  await page.getByLabel(/^Full name/).fill('E2E Receptionist');
  await page.getByLabel(/^Mobile/).fill(mobile());
  await page.getByLabel(/^E-mail/).fill(`e2e.rec.${tag}@test.mv`);
  await page.getByRole('button', { name: 'Add and invite' }).click();
  await stepUpIfAsked(page, ownerSecret);
  await expect(page.getByText('E2E Receptionist was added and sent a sign-in invitation.')).toBeVisible();
  await expect(page.getByText('Receptionist · invited')).toBeVisible();
  await axe(page, 'doctor/practice approved');
  const practice = await db.hospital.findFirstOrThrow({ where: { name: practiceName } });
  expect(await db.userInvite.count({ where: { hospitalId: practice.id, role: 'receptionist' } })).toBe(1);
});
