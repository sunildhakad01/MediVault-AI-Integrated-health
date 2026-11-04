// Phase 13 teleconsult journey (brief §6 Phase 13; RT-2): doctor and patient join the same online
// appointment in two browsers with fake camera and microphone, the doctor admits the patient and
// the call connects; the doctor's notes survive the call dropping and the tab being lost (kept on
// the device, encrypted, until saved), and the saved note reaches the consultation record.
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
const PIN = process.env.SEED_USER_PIN;
const db = new PrismaClient({ datasources: { db: { url: process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL } } });
const NOTE = `Home BP 128/82; throat congested, no exudate (e2e ${Date.now()})`;

test.use({
  launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] },
  permissions: ['camera', 'microphone'],
});

let patient;
let doctor;
let appt;

// The accessibility crawl only reaches this page's error state; the call's states are here.
const axeFindings = [];
async function axe(page, label) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  for (const v of r.violations.filter((x) => x.impact === 'serious' || x.impact === 'critical'))
    axeFindings.push(`${label}: ${v.id} ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`);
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

test.beforeAll(async () => {
  if (!PASSWORD || !PIN) throw new Error('SEED_USER_PASSWORD / SEED_USER_PIN must be set in backend/.env');
  patient = await db.patient.findFirstOrThrow({ where: { user: { email: 'e2e.patient@test.mv' } }, select: { id: true, userId: true } });
  doctor = await db.doctor.findFirstOrThrow({ where: { user: { email: 'e2e.doctor@test.mv' } }, select: { id: true, userId: true, hospitalId: true } });
  const startsAt = new Date(Math.floor(Date.now() / 60_000) * 60_000);
  appt = await db.appointment.create({
    data: { patientId: patient.id, doctorId: doctor.id, hospitalId: doctor.hospitalId, startsAt, endsAt: new Date(startsAt.getTime() + 1_800_000), status: 'confirmed', consultationType: 'online', reason: 'E2E teleconsult' },
  });
  const grant = await db.consentGrant.create({
    data: { patientId: patient.id, granteeUserId: doctor.userId, categories: ['DEMOGRAPHICS', 'ENCOUNTERS', 'DIAGNOSES', 'PRESCRIPTIONS'], purpose: 'TREATMENT', sourceAppointmentId: appt.id, validUntil: new Date(Date.now() + 3_600_000), grantedBy: patient.userId },
  });
  await db.consentEvent.create({ data: { grantId: grant.id, patientId: patient.id, type: 'GRANTED', actorUserId: patient.userId, details: { source: 'e2e' } } });
  await db.mfaFactor.updateMany({ where: { userId: doctor.userId, disabledAt: null }, data: { disabledAt: new Date() } });
  await db.recoveryCode.updateMany({ where: { userId: doctor.userId, usedAt: null }, data: { usedAt: new Date() } });
  await db.user.update({ where: { userId: doctor.userId }, data: { sessionPinHash: null } });
});

test.afterAll(async () => {
  for (const g of await db.consentGrant.findMany({ where: { sourceAppointmentId: appt?.id, revokedAt: null }, select: { id: true } })) {
    await db.consentGrant.update({ where: { id: g.id }, data: { revokedAt: new Date(), revokedBy: patient.userId, revokeReason: 'e2e done' } });
    await db.consentEvent.create({ data: { grantId: g.id, patientId: patient.id, type: 'REVOKED', actorUserId: patient.userId, details: { source: 'e2e' } } });
  }
  await db.$disconnect();
});

test('teleconsult: the call connects; notes survive a dropped connection and a reload', async ({ browser }) => {
  test.setTimeout(300_000);
  // Doctor.
  const dctx = await browser.newContext({ permissions: ['camera', 'microphone'] });
  let d = await dctx.newPage();
  await d.goto('/login/?as=staff');
  await d.getByRole('button', { name: 'Doctor & hospital staff' }).click();
  await d.fill('#mv-identifier', 'e2e.doctor@test.mv');
  await d.fill('#mv-secret', PASSWORD);
  await d.getByRole('button', { name: 'Sign in' }).click();
  await expect(d.getByAltText('Authenticator QR code')).toBeVisible();
  const secret = (await d.locator('code').first().textContent()).trim();
  await d.locator('input[autocomplete="one-time-code"]').fill(generateSync({ secret }));
  await d.getByRole('button', { name: 'Turn on two-step verification' }).click();
  await d.getByLabel('I have saved my recovery codes').check();
  await d.getByRole('button', { name: 'Continue' }).click();
  await d.waitForURL('**/doctor/dashboard/**');
  await d.getByRole('textbox', { name: 'Session PIN' }).fill('482915');
  await d.getByRole('button', { name: 'Set session PIN' }).click();
  await expect(d.getByRole('dialog')).toHaveCount(0);
  await d.goto(`/consult/${appt.id}/`);
  await expect(d.getByText('Waiting for the patient to arrive…')).toBeVisible({ timeout: 30_000 });
  await axe(d, 'doctor waiting');

  // Patient.
  const pctx = await browser.newContext({ permissions: ['camera', 'microphone'] });
  const p = await pctx.newPage();
  const t0 = new Date(Date.now() - 2000);
  await p.goto('/login/');
  await p.fill('#mv-identifier', 'e2e.patient@test.mv');
  await p.fill('#mv-secret', PIN);
  await p.getByRole('button', { name: 'Sign in' }).click();
  const newDevice = p.getByText('This device is new');
  await Promise.race([newDevice.waitFor({ timeout: 60_000 }), p.waitForURL('**/patient/dashboard/**', { timeout: 60_000 })]);
  if (await newDevice.isVisible()) {
    await p.locator('input[autocomplete="one-time-code"]').fill(await otpFor('e2e.patient@test.mv', t0));
    await p.getByRole('button', { name: 'Verify' }).click();
  }
  await p.waitForURL('**/patient/dashboard/**', { timeout: 60_000 });
  await p.goto(`/consult/${appt.id}/`);
  await expect(p.getByText("You're in the waiting room.")).toBeVisible({ timeout: 30_000 });
  await axe(p, 'patient waiting room');

  // The doctor admits; both are in the call with media flowing.
  await expect(d.getByText('Your patient is in the waiting room.')).toBeVisible({ timeout: 30_000 });
  await axe(d, 'doctor admit');
  await d.getByRole('button', { name: /Admit patient/ }).click();
  await expect(d.getByRole('button', { name: 'End consultation' })).toBeVisible({ timeout: 30_000 });
  await expect(p.getByRole('button', { name: 'End consultation' })).toBeVisible({ timeout: 30_000 });
  await expect
    .poll(() => d.evaluate(() => [...document.querySelectorAll('video')].some((v) => v.srcObject && v.srcObject.getTracks().some((t) => t.readyState === 'live') && !v.muted)), { timeout: 45_000 })
    .toBe(true);

  await axe(d, 'doctor in call');
  await axe(p, 'patient in call');

  // Notes, then the call drops.
  await d.locator('#consult-notes').fill(NOTE);
  await d.waitForTimeout(3_000); // the on-device draft is written after a short pause in typing
  // The doctor's tab dies mid-call (offline emulation would not sever the open socket).
  await d.close({ runBeforeUnload: false });
  await expect(p.getByText('The other participant left the call')).toBeVisible({ timeout: 45_000 });
  await axe(p, 'patient, other participant left');
  d = await dctx.newPage();
  await d.goto(`/consult/${appt.id}/`);
  const kept = d.getByRole('alert').filter({ hasText: 'Unsaved notes from earlier in this session were kept on this device.' });
  await expect(kept).toBeVisible({ timeout: 30_000 });
  await kept.getByRole('button', { name: 'Restore them' }).click();
  await expect(d.locator('#consult-notes')).toHaveValue(NOTE);
  await axe(d, 'doctor, notes restored');

  // Saved to the consultation record (server confirmed: the field clears only after it answers).
  await d.getByRole('button', { name: 'Save note' }).click();
  await expect(d.locator('#consult-notes')).toHaveValue('');
  const note = await db.consultationNote.findFirstOrThrow({ where: { appointmentId: appt.id }, select: { examinationFindings: true } });
  expect(note.examinationFindings).toContain(NOTE);
  expect(axeFindings).toEqual([]);
  await pctx.close();
  await dctx.close();
});
