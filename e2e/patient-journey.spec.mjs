// Phase 13 patient journey (brief §6 Phase 13, first E2E scenario), one new patient end to end:
// registration → e-mail OTP via Mailpit → PIN → mobile OTP → profile → booking with consent →
// the doctor completes and signs a General encounter → the patient sees the encounter summary →
// the patient revokes consent → the doctor loses access → the audit shows every step.
// The five specialty workspaces run the same sign → patient-output path in their own specs
// (nutrition, physio, psych, derm, dental). Each run registers a new synthetic patient.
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

const MAIL = process.env.E2E_MAILPIT || 'http://127.0.0.1:8025';
const PASSWORD = process.env.SEED_USER_PASSWORD;
const db = new PrismaClient({ datasources: { db: { url: process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL } } });

// One fixture concept so coded entry works before the human-supplied ICD-10 file is imported (§4).
const CODE = { system: 'ICD10', code: 'J06.9', version: 'e2e-fixture', display: 'Acute upper respiratory infection, unspecified' };
const stamp = Date.now();
const EMAIL = `e2e.journey.${stamp}@test.mv`;
const MOBILE = `9${String(stamp).slice(-9)}`;
const PIN = '730592';
const NAME = `Journey ${String(stamp).slice(-6)}`;
// Tomorrow in India: a whole day of the doctor's slots is still ahead.
const DATE = new Date(stamp + 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

let doctor;
let patient;
let appointmentId;
let grantId;
let encounterId;
let revokedAt;
let pctx;
let p;
let dctx;
let d;
let totpSecret;
const axeFindings = [];

async function axe(page, label) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  for (const v of r.violations.filter((x) => x.impact === 'serious' || x.impact === 'critical'))
    axeFindings.push(`${label}: ${v.id} (${v.nodes.length}) ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`);
}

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

async function stepUpIfAsked(page) {
  const dialog = page.getByRole('dialog', { name: "Confirm it's you" });
  if (await dialog.isVisible({ timeout: 2000 }).catch(() => false)) {
    await dialog.getByLabel('Password').fill(PASSWORD);
    await dialog.getByLabel('Authenticator code or recovery code').fill(generateSync({ secret: totpSecret }));
    await dialog.getByRole('button', { name: 'Confirm' }).click();
  }
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }) => {
  if (!PASSWORD) throw new Error('SEED_USER_PASSWORD must be set in backend/.env');
  doctor = await db.doctor.findFirstOrThrow({ where: { user: { email: 'e2e.doctor@test.mv' } }, select: { id: true, userId: true, fullName: true } });
  // The doctor works tomorrow (all day) unless a schedule for that weekday already exists.
  const dayOfWeek = new Date(`${DATE}T00:00:00.000Z`).getUTCDay();
  const existing = await db.doctorAvailability.findFirst({ where: { doctorId: doctor.id, dayOfWeek, isActive: true, deletedAt: null } });
  if (!existing) await db.doctorAvailability.create({ data: { doctorId: doctor.id, dayOfWeek, startMinute: 0, endMinute: 1440, slotDurationMinutes: 30 } });
  await db.terminologyConcept.upsert({
    where: { system_code_version: { system: CODE.system, code: CODE.code, version: CODE.version } },
    update: { active: true, display: CODE.display },
    create: CODE,
  });
  pctx = await browser.newContext();
  p = await pctx.newPage();
});

test.afterAll(async () => {
  await pctx?.close();
  await dctx?.close();
  await db.$disconnect();
});

test('1 · registration: e-mail OTP, PIN, mobile OTP, profile', async () => {
  test.setTimeout(180_000);
  await p.goto('/register/?role=patient');
  await expect(p.getByRole('heading', { name: 'Create your patient account' })).toBeVisible();
  await axe(p, 'registration');
  await p.getByRole('button', { name: 'Email', exact: true }).click();
  await p.getByLabel('Email', { exact: true }).fill(EMAIL);
  let t0 = new Date(Date.now() - 2000);
  await p.getByRole('button', { name: 'Send verification code' }).click();
  await p.locator('input[autocomplete="one-time-code"]').fill(await otpFor(EMAIL, t0));
  await p.getByRole('button', { name: 'Verify' }).click();
  await p.getByLabel('First name').fill('Journey');
  await p.getByLabel('Last name').fill(String(stamp).slice(-6));
  await p.getByLabel('PIN', { exact: true }).fill(PIN);
  await p.getByLabel('Repeat PIN').fill(PIN);
  await p.getByRole('button', { name: 'Create account' }).click();

  await p.waitForURL('**/patient/register/**');
  await expect(p.getByRole('heading', { name: 'Complete Your Patient Profile' })).toBeVisible();
  await p.getByLabel(/Mobile Number/).fill(MOBILE);
  t0 = new Date(Date.now() - 2000);
  await p.getByRole('button', { name: 'Send OTP' }).click();
  await p.getByPlaceholder('000000').fill(await otpFor(`91${MOBILE}@sms.mailpit.test`, t0));
  await p.getByRole('button', { name: 'Verify OTP' }).click();
  await p.getByLabel(/Full Name/).fill(NAME);
  await p.getByLabel(/Date of Birth/).fill('1990-05-14');
  await p.getByLabel(/Gender/).selectOption('Female');
  await axe(p, 'patient profile');
  await p.getByRole('button', { name: 'Complete Registration' }).click();
  await p.waitForURL('**/patient/dashboard/**');

  patient = await db.patient.findFirstOrThrow({ where: { user: { email: EMAIL } }, select: { id: true, userId: true, fullName: true, phone: true } });
  expect(patient).toMatchObject({ fullName: NAME, phone: `+91${MOBILE}` });
  const user = await db.user.findUniqueOrThrow({ where: { userId: patient.userId }, select: { isEmailVerified: true, pinHash: true } });
  expect(user.isEmailVerified).toBe(true);
  expect(user.pinHash).toBeTruthy();
});

test('2 · booking with the consent screen creates the appointment and the grant', async () => {
  test.setTimeout(120_000);
  await p.goto('/patient/appointment/');
  await p.getByLabel('Doctor Name').fill(doctor.fullName);
  await p.getByRole('button', { name: /Search/ }).click();
  await expect(p.getByRole('heading', { name: `Dr. ${doctor.fullName}` })).toBeVisible();
  // The doctor's card: the sidebar and the header have a button of the same name, earlier in the page.
  await p.getByRole('button', { name: 'Book Appointment' }).last().click();
  await p.getByLabel(/Select Date/).fill(DATE);
  const slot = p.getByRole('button', { name: /^\d{1,2}:\d{2}\s?(AM|PM)$/ }).first();
  await expect(slot).toBeVisible();
  await slot.click();
  await p.getByLabel(/Reason for Visit/).fill('Sore throat and fever for two days');
  const consent = p.getByRole('group', { name: 'Access to your records' });
  await expect(consent).toContainText('Psychotherapy session notes are never included');
  await expect(consent.getByRole('checkbox')).toBeChecked();
  await axe(p, 'booking with consent');
  await p.getByRole('button', { name: 'Confirm Appointment' }).click();
  await expect(p.getByRole('heading', { name: 'Appointment Confirmed!' })).toBeVisible();

  const appt = await db.appointment.findFirstOrThrow({ where: { patientId: patient.id, doctorId: doctor.id }, select: { id: true, status: true } });
  appointmentId = appt.id;
  const grant = await db.consentGrant.findFirstOrThrow({
    where: { patientId: patient.id, granteeUserId: doctor.userId, sourceAppointmentId: appt.id, revokedAt: null },
    select: { id: true, categories: true, purpose: true },
  });
  grantId = grant.id;
  expect(grant.purpose).toBe('TREATMENT');
  expect(grant.categories).not.toContain('PSYCHOTHERAPY_NOTES');
  expect(await db.consentEvent.count({ where: { grantId, type: 'GRANTED' } })).toBe(1);
});

test('3 · the doctor completes and signs a General encounter', async ({ browser }) => {
  test.setTimeout(240_000);
  // Fresh TOTP enrolment (e2e-seed resets it; other specs may have enrolled since).
  await db.mfaFactor.updateMany({ where: { userId: doctor.userId, disabledAt: null }, data: { disabledAt: new Date() } });
  await db.recoveryCode.updateMany({ where: { userId: doctor.userId, usedAt: null }, data: { usedAt: new Date() } });
  await db.user.update({ where: { userId: doctor.userId }, data: { sessionPinHash: null } });
  dctx = await browser.newContext();
  d = await dctx.newPage();
  await d.goto('/login/?as=staff');
  await d.getByRole('button', { name: 'Doctor & hospital staff' }).click();
  await d.fill('#mv-identifier', 'e2e.doctor@test.mv');
  await d.fill('#mv-secret', PASSWORD);
  await d.getByRole('button', { name: 'Sign in' }).click();
  await expect(d.getByAltText('Authenticator QR code')).toBeVisible();
  totpSecret = (await d.locator('code').first().textContent()).trim();
  await d.locator('input[autocomplete="one-time-code"]').fill(generateSync({ secret: totpSecret }));
  await d.getByRole('button', { name: 'Turn on two-step verification' }).click();
  await d.getByLabel('I have saved my recovery codes').check();
  await d.getByRole('button', { name: 'Continue' }).click();
  await d.waitForURL('**/doctor/dashboard/**');
  await d.getByRole('textbox', { name: 'Session PIN' }).fill('482915');
  await d.getByRole('button', { name: 'Set session PIN' }).click();
  await expect(d.getByRole('dialog')).toHaveCount(0);

  await d.goto(`/doctor/patients/${patient.id}/?appointmentId=${appointmentId}`);
  await expect(d.getByTestId('patient-banner')).toContainText(NAME);
  await d.getByRole('button', { name: `Start encounter for ${NAME}` }).click();
  await d.waitForURL('**/encounters/**');
  encounterId = d.url().match(/encounters\/([0-9a-f-]{36})/)[1];

  await expect(d.getByText(`Allergies not yet assessed for ${NAME}`)).toBeVisible();
  await d.getByText('No known allergies', { exact: true }).click();
  await d.getByRole('button', { name: 'Record allergy review' }).click();
  await expect(d.getByText('Confirmed in this encounter at')).toBeVisible();
  const meds = d.getByRole('button', { name: 'Confirm current medicines' });
  if (await meds.isVisible().catch(() => false)) await meds.click();
  await d.getByRole('button', { name: 'Next: Record' }).click();
  await d.getByLabel(/Chief complaint/).fill('Sore throat and fever for two days');
  await d.getByRole('button', { name: 'Next: Decide' }).click();
  await d.getByRole('button', { name: 'Add diagnosis' }).click();
  await d.getByRole('combobox').first().fill('J06');
  await d.getByRole('option', { name: /J06\.9/ }).click();
  await d.getByLabel(/^Plan/).fill('Fluids, rest; review if not better in 3 days');
  await d.getByRole('button', { name: 'Next: Sign' }).click();
  await d.getByRole('button', { name: 'Sign encounter' }).click();
  await stepUpIfAsked(d);
  await expect(d.getByRole('heading', { name: 'Signed — version 1' })).toBeVisible();
  await axe(d, 'encounter signed');
  expect(await db.encounter.findUniqueOrThrow({ where: { id: encounterId }, select: { status: true, workspace: true } })).toEqual({ status: 'SIGNED', workspace: 'GENERAL' });
});

test('4 · the patient sees the encounter summary', async () => {
  test.setTimeout(120_000);
  await expect
    .poll(async () => db.clinicalDocument.count({ where: { generatedKind: 'ENCOUNTER_SUMMARY', sourceId: encounterId } }), { timeout: 60_000 })
    .toBe(1);
  const doc = await db.clinicalDocument.findFirstOrThrow({ where: { generatedKind: 'ENCOUNTER_SUMMARY', sourceId: encounterId }, select: { id: true, title: true } });
  const mine = await (await p.request.get('/api/v1/records/?limit=100')).json();
  expect(mine.data.map((x) => x.id)).toContain(doc.id);
  await p.goto('/patient/records/');
  await expect(p.getByText(doc.title, { exact: true }).first()).toBeVisible();
  await axe(p, 'patient records');
});

test('5 · the patient revokes consent; the doctor loses access at the next request', async () => {
  test.setTimeout(120_000);
  // With consent the doctor's chart answers.
  expect((await d.request.get(`/api/v1/patients/${patient.id}/banner/`)).status()).toBe(200);

  await p.goto('/patient/consents/');
  const row = p.getByRole('listitem').filter({ hasText: doctor.fullName });
  await expect(row).toHaveCount(1);
  await row.getByRole('button', { name: 'Revoke' }).click();
  const dialog = p.getByRole('alertdialog', { name: 'Revoke access to your records?' });
  await expect(dialog).toContainText(`${doctor.fullName} will no longer be able to open your records`);
  await axe(p, 'revoke confirmation');
  await dialog.getByRole('button', { name: `Revoke ${doctor.fullName}'s access` }).click();
  await expect(p.getByText(`Access revoked. ${doctor.fullName} can no longer view your records.`)).toBeVisible();
  const grant = await db.consentGrant.findUniqueOrThrow({ where: { id: grantId }, select: { revokedAt: true, revokedBy: true } });
  expect(grant.revokedBy).toBe(patient.userId);
  revokedAt = grant.revokedAt;
  expect(revokedAt).toBeTruthy();

  const denied = await d.request.get(`/api/v1/patients/${patient.id}/banner/`);
  expect(denied.status()).toBe(403);
  await d.goto(`/doctor/patients/${patient.id}/`);
  await expect(d.getByText('You do not have access to this patient. Their consent may not cover you, or it was revoked.')).toBeVisible();
});

test('6 · the audit shows every step', async () => {
  test.setTimeout(60_000);
  const rows = await db.accessAudit.findMany({
    where: { patientId: patient.id },
    select: { actorUserId: true, action: true, decision: true, basis: true, consentGrantId: true, resourceType: true, occurredAt: true },
    orderBy: { seq: 'asc' },
  });
  const byDoctor = rows.filter((r) => r.actorUserId === doctor.userId);
  // Before the revocation: the doctor read and signed under this grant.
  const before = byDoctor.filter((r) => r.occurredAt < revokedAt);
  expect(before.some((r) => r.decision === 'ALLOW' && r.basis === 'CONSENT' && r.consentGrantId === grantId && r.action === 'READ')).toBe(true);
  expect(before.some((r) => r.decision === 'ALLOW' && r.action === 'SIGN')).toBe(true);
  expect(before.every((r) => r.decision === 'ALLOW')).toBe(true);
  // After it: refused, and nothing allowed.
  const after = byDoctor.filter((r) => r.occurredAt >= revokedAt);
  expect(after.some((r) => r.decision === 'DENY')).toBe(true);
  expect(after.filter((r) => r.decision === 'ALLOW')).toEqual([]);
  // The patient's own reads are recorded as such.
  expect(rows.some((r) => r.actorUserId === patient.userId && r.basis === 'SELF')).toBe(true);
  // The consent history keeps both events.
  const events = await db.consentEvent.findMany({ where: { grantId }, select: { type: true, actorUserId: true }, orderBy: { occurredAt: 'asc' } });
  expect(events.map((e) => e.type)).toEqual(['GRANTED', 'REVOKED']);
  expect(events.every((e) => e.actorUserId === patient.userId)).toBe(true);

  // And the patient sees the doctor in "Who accessed my record".
  await p.goto('/patient/access-log/');
  await expect(p.getByText(doctor.fullName).first()).toBeVisible();
  await axe(p, 'access log');
});

test('the journey screens have 0 serious/critical axe violations', () => {
  expect(axeFindings).toEqual([]);
});
