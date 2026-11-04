// Phase 10f (brief §7.0.1, N-32): a doctor the hospital registered signs in → the banner says
// clinical work waits on verification → the onboarding wizard shows the workspace their specialty
// opens and refuses a profession mismatch → they correct the specialty, upload a signature and the
// council registration certificate and submit → the hospital administrator verifies them → the
// doctor's workspace opens. A platform administrator maps a specialty in use that is not in the
// list (step-up). axe on every new screen.
// Needs: dev stack up (API, worker, web) and `node backend/scripts/e2e-seed.js`.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const require = createRequire(import.meta.url);
require('dotenv').config({ path: fileURLToPath(new URL('../backend/.env', import.meta.url)), quiet: true });
const backendRequire = createRequire(new URL('../backend/package.json', import.meta.url));
const { PrismaClient } = backendRequire('@prisma/client');
const sharp = backendRequire('sharp');
const { generateSync } = require('otplib');

const PASSWORD = process.env.SEED_USER_PASSWORD;
const db = new PrismaClient({ datasources: { db: { url: process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL } } });

const tag = Date.now().toString(36);
const unmappedSpecialty = `E2E Trichology ${tag}`;
const STAFF = ['e2e.newdoc@test.mv', 'e2e.hadmin@test.mv', 'e2e.admin@test.mv'];
const axeFindings = [];
const pdf = Buffer.from('%PDF-1.4\n1 0 obj << /Title (E2E council registration) >> endobj\n%%EOF\n');

let ctx;
let page;
let doctor;

test.describe.configure({ mode: 'serial' });

async function axe(p, label) {
  const r = await new AxeBuilder({ page: p }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  for (const v of r.violations.filter((x) => x.impact === 'serious' || x.impact === 'critical'))
    axeFindings.push(`${label}: ${v.id} (${v.nodes.length}) ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`);
}

/** Signs a seeded staff member in, enrolling the authenticator and setting the session PIN. */
async function staffSignIn(p, email) {
  await p.goto('/login/?as=staff');
  await p.getByRole('button', { name: 'Doctor & hospital staff' }).click();
  await p.fill('#mv-identifier', email);
  await p.fill('#mv-secret', PASSWORD);
  await p.getByRole('button', { name: 'Sign in' }).click();
  await expect(p.getByAltText('Authenticator QR code')).toBeVisible();
  const secret = (await p.locator('code').first().textContent()).trim();
  await p.locator('input[autocomplete="one-time-code"]').fill(generateSync({ secret }));
  await p.getByRole('button', { name: 'Turn on two-step verification' }).click();
  await p.getByLabel('I have saved my recovery codes').check();
  await p.getByRole('button', { name: 'Continue' }).click();
  await p.waitForURL((u) => !u.pathname.startsWith('/login'));
  const pin = p.getByRole('dialog', { name: 'Set your session PIN' });
  if (await pin.waitFor({ timeout: 8_000 }).then(() => true, () => false)) {
    await p.getByRole('textbox', { name: 'Session PIN' }).fill('482915');
    await p.getByRole('button', { name: 'Set session PIN' }).click();
    await expect(p.getByRole('dialog')).toHaveCount(0);
  }
  return secret;
}

/**
 * Both decisions are step-up actions. A sign-in with the authenticator is itself a fresh step-up,
 * so the dialog appears only once that window has passed; the refusal without a fresh step-up
 * (STEP_UP_REQUIRED) is asserted in backend/tests/integration/onboarding-api.test.ts.
 */
async function stepUpIfAsked(p, secret) {
  const dialog = p.getByRole('dialog', { name: "Confirm it's you" });
  if (await dialog.waitFor({ timeout: 5_000 }).then(() => true, () => false)) {
    await dialog.getByLabel('Password').fill(PASSWORD);
    await dialog.getByLabel('Authenticator code or recovery code').fill(generateSync({ secret }));
    await dialog.getByRole('button', { name: 'Confirm' }).click();
  }
}

/** The staff accounts as e2e-seed leaves them (no TOTP, no session PIN), whichever spec ran before. */
async function resetStaff() {
  const staff = await db.user.findMany({ where: { email: { in: STAFF } }, select: { userId: true } });
  const ids = staff.map((u) => u.userId);
  await db.mfaFactor.updateMany({ where: { userId: { in: ids }, disabledAt: null }, data: { disabledAt: new Date() } });
  await db.recoveryCode.updateMany({ where: { userId: { in: ids }, usedAt: null }, data: { usedAt: new Date() } });
  await db.user.updateMany({ where: { userId: { in: ids } }, data: { sessionPinHash: null } });
}

test.beforeAll(async ({ browser }) => {
  if (!PASSWORD) throw new Error('SEED_USER_PASSWORD must be set in backend/.env');
  await resetStaff();
  doctor = await db.doctor.findFirstOrThrow({
    where: { user: { email: 'e2e.newdoc@test.mv' } },
    select: { id: true, hospitalId: true, status: true, onboardingSubmittedAt: true },
  });
  expect(doctor, 'run node backend/scripts/e2e-seed.js first').toMatchObject({ status: 'pending_hospital', onboardingSubmittedAt: null });
  // A doctor whose specialty is not in the controlled list (as a legacy or imported row would be).
  const user = await db.user.create({ data: { email: `e2e.trich.${tag}@test.mv`, role: 'doctor', isEmailVerified: true } });
  await db.doctor.create({
    data: {
      userId: user.userId,
      fullName: `E2E Trichologist ${tag}`,
      email: user.email,
      doctorType: 'hospital',
      hospitalId: doctor.hospitalId,
      specialization: unmappedSpecialty,
      status: 'inactive',
    },
  });
  ctx = await browser.newContext();
  page = await ctx.newPage();
});

test.afterAll(async () => {
  await resetStaff();
  await ctx?.close();
  await db.$disconnect();
  expect(axeFindings, axeFindings.join('\n')).toEqual([]);
});

test('an unverified doctor completes onboarding: mismatch refused, specialty corrected, documents uploaded, submitted', async () => {
  test.setTimeout(150_000);
  await staffSignIn(page, 'e2e.newdoc@test.mv');
  await page.goto('/doctor/dashboard/');
  const banner = page.getByText('Your credentials are awaiting verification — clinical work opens once they are verified.');
  await expect(banner).toBeVisible();
  await expect(page.getByRole('button', { name: 'My Onboarding' }).first()).toBeVisible();
  await axe(page, 'doctor/dashboard unverified');

  await page.getByRole('link', { name: 'Complete or review your onboarding' }).click();
  await page.waitForURL('**/doctor/onboarding/**');
  await expect(page.getByText('Awaiting verification by your hospital')).toBeVisible();
  // The seeded medical practitioner picked Dentistry: the wizard says the hospital cannot verify it.
  await expect(page.getByText('Workspace for Dentistry:')).toBeVisible();
  await expect(page.getByText('Your hospital cannot verify this combination.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Submit for verification' })).toBeDisabled();
  await expect(page.getByRole('listitem').filter({ hasText: 'Council registration certificate (upload)' })).toBeVisible();
  await axe(page, 'doctor/onboarding mismatch');

  await page.getByRole('combobox', { name: 'Specialty', exact: true }).selectOption('Dermatology');
  await page.getByRole('button', { name: 'Save details' }).click();
  await expect(page.getByText('Details saved.')).toBeVisible();
  await expect(page.getByText('Workspace for Dermatology:')).toBeVisible();
  await expect(page.getByText('Your hospital cannot verify this combination.')).toHaveCount(0);

  const png = await sharp({ create: { width: 400, height: 120, channels: 3, background: '#ffffff' } }).png().toBuffer();
  await page.getByLabel(/^Signature image/).setInputFiles({ name: 'signature.png', mimeType: 'image/png', buffer: png });
  await page.getByRole('button', { name: 'Upload signature' }).click();
  await expect(page.getByText('Signature saved.')).toBeVisible();
  await page.getByLabel('Document', { exact: true }).selectOption('REGISTRATION_CERTIFICATE');
  await page.getByLabel(/^File \(PDF or image\)/).setInputFiles({ name: 'council-registration.pdf', mimeType: 'application/pdf', buffer: pdf });
  await page.getByRole('button', { name: 'Upload document' }).click();
  await expect(page.getByText('Document saved.')).toBeVisible();
  await expect(page.getByRole('list', { name: 'Your documents' })).toContainText('council-registration.pdf');
  await expect(page.getByText('Everything required is in place.')).toBeVisible();
  await axe(page, 'doctor/onboarding complete');

  await page.getByRole('button', { name: 'Submit for verification' }).click();
  await expect(page.getByText('Submitted — your hospital has been told and will verify your credentials.')).toBeVisible();
  await expect(page.getByText(/Awaiting verification by your hospital — submitted/)).toBeVisible();

  const row = await db.doctor.findUniqueOrThrow({
    where: { id: doctor.id },
    select: { specialization: true, status: true, onboardingSubmittedAt: true, signatureFileId: true },
  });
  expect(row).toMatchObject({ specialization: 'Dermatology', status: 'pending_hospital' });
  expect(row.onboardingSubmittedAt).not.toBeNull();
  expect(row.signatureFileId).not.toBeNull();
  const docs = await db.applicationDocument.findMany({ where: { doctorId: doctor.id, withdrawnAt: null } });
  expect(docs.map((d) => d.kind)).toEqual(['REGISTRATION_CERTIFICATE']);
});

test('the hospital administrator reviews the credentials and verifies the doctor', async ({ browser }) => {
  test.setTimeout(120_000);
  const hctx = await browser.newContext();
  const h = await hctx.newPage();
  const secret = await staffSignIn(h, 'e2e.hadmin@test.mv');
  await h.goto(`/hospital/doctors/${doctor.id}/`);
  await expect(h.getByRole('button', { name: 'Download council registration certificate' })).toBeVisible();
  await axe(h, 'hospital/doctors/[id] verification');
  await h.getByRole('button', { name: 'Verify credentials' }).click();
  await stepUpIfAsked(h, secret);
  await expect(h.getByText('Verified — the doctor can now work clinically.')).toBeVisible();
  await hctx.close();
  expect(await db.doctor.findUniqueOrThrow({ where: { id: doctor.id }, select: { status: true } })).toEqual({ status: 'approved' });
});

test('the verified doctor works in the workspace their specialty opens', async () => {
  await page.goto('/doctor/dashboard/');
  await expect(page.getByText('Workspace: Dermatology').first()).toBeVisible();
  await expect(page.getByText('Your credentials are awaiting verification — clinical work opens once they are verified.')).toHaveCount(0);
  await axe(page, 'doctor/dashboard verified');
});

test('a platform administrator maps a specialty in use that is not in the list (step-up)', async ({ browser }) => {
  test.setTimeout(120_000);
  const actx = await browser.newContext();
  const a = await actx.newPage();
  const secret = await staffSignIn(a, 'e2e.admin@test.mv');
  await a.goto('/admin/specialties/');
  await expect(a.getByRole('heading', { name: 'Specialties and workspaces' })).toBeVisible();
  await a.getByRole('combobox', { name: `Workspace for ${unmappedSpecialty}`, exact: true }).selectOption('DERMATOLOGY');
  await axe(a, 'admin/specialties');
  await a.getByRole('button', { name: `Map ${unmappedSpecialty}` }).click();
  await stepUpIfAsked(a, secret);
  await expect(a.getByText(`${unmappedSpecialty} added to the list, opening Dermatology.`)).toBeVisible();
  await expect(a.getByRole('row').filter({ hasText: unmappedSpecialty })).toContainText('Dermatology');
  await actx.close();
  const mapped = await db.specialtyWorkspaceMap.findFirstOrThrow({ where: { specialtyKey: unmappedSpecialty.toLowerCase() } });
  expect(mapped).toMatchObject({ workspace: 'DERMATOLOGY', seeded: false });
});
