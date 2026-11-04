// V11 keyboard-only journey (brief §0.2 V11): a doctor signs in, enrols the authenticator, opens
// the appointment's encounter, records it and signs it without the mouse. Every control is
// reached with Tab / Shift+Tab (fails if it is not in the tab order within 120 presses) and used
// with Enter, Space, arrows or typing; each focused control must show a visible focus indicator.
// Needs: dev stack up (API, worker, web) and `node backend/scripts/e2e-seed.js`.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';

const require = createRequire(import.meta.url);
require('dotenv').config({ path: fileURLToPath(new URL('../backend/.env', import.meta.url)), quiet: true });
const backendRequire = createRequire(new URL('../backend/package.json', import.meta.url));
const { PrismaClient } = backendRequire('@prisma/client');
const { generateSync } = require('otplib');

const PASSWORD = process.env.SEED_USER_PASSWORD;
const db = new PrismaClient({ datasources: { db: { url: process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL } } });
const CODE = { system: 'ICD10', code: 'J06.9', version: 'e2e-fixture', display: 'Acute upper respiratory infection, unspecified' };
const unfocusable = [];

/** Tabs (forwards, then backwards) until `target` has focus; records a missing focus indicator. */
async function tabTo(page, target, label) {
  const el = await target.elementHandle();
  for (const key of ['Tab', 'Shift+Tab']) {
    for (let i = 0; i < 120; i++) {
      if (await page.evaluate((e) => document.activeElement === e, el)) {
        const visible = await page.evaluate((e) => {
          const s = getComputedStyle(e);
          const ring = s.boxShadow && s.boxShadow !== 'none';
          const outline = s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0;
          return ring || outline;
        }, el);
        if (!visible) unfocusable.push(`${label}: no visible focus indicator`);
        return;
      }
      await page.keyboard.press(key);
    }
  }
  throw new Error(`${label} is not reachable with the keyboard`);
}
const press = async (page, target, label, key = 'Enter') => {
  await tabTo(page, target, label);
  await page.keyboard.press(key);
};
const type = async (page, target, label, text) => {
  await tabTo(page, target, label);
  await page.keyboard.type(text);
};

let patient;
let doctor;
let appt;

test.beforeAll(async () => {
  if (!PASSWORD) throw new Error('SEED_USER_PASSWORD must be set in backend/.env');
  patient = await db.patient.findFirstOrThrow({ where: { user: { email: 'e2e.patient@test.mv' } }, select: { id: true, fullName: true, userId: true } });
  doctor = await db.doctor.findFirstOrThrow({ where: { user: { email: 'e2e.doctor@test.mv' } }, select: { id: true, userId: true, hospitalId: true } });
  // Start from a patient whose allergies were never assessed (entries are inactivated, never deleted).
  await db.patientAllergy.updateMany({
    where: { patientId: patient.id, active: true },
    data: { active: false, inactivatedBy: doctor.userId, inactivatedAt: new Date(), inactivatedReason: 'e2e reset' },
  });
  await db.patient.update({ where: { id: patient.id }, data: { allergyStatus: 'NOT_YET_ASSESSED', allergyStatusRecordedAt: null, allergyStatusRecordedBy: null } });
  await db.terminologyConcept.upsert({
    where: { system_code_version: { system: CODE.system, code: CODE.code, version: CODE.version } },
    update: { active: true, display: CODE.display },
    create: CODE,
  });
  const startsAt = new Date(Math.floor(Date.now() / 60_000) * 60_000 - 5_400_000);
  appt = await db.appointment.create({
    data: { patientId: patient.id, doctorId: doctor.id, hospitalId: doctor.hospitalId, startsAt, endsAt: new Date(startsAt.getTime() + 1_800_000), status: 'confirmed', reason: 'E2E keyboard journey' },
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

test('V11: sign-in → encounter → sign with the keyboard only', async ({ page }) => {
  test.setTimeout(300_000);
  // Sign-in and authenticator enrolment.
  await page.goto('/login/?as=staff');
  await press(page, page.getByRole('button', { name: 'Doctor & hospital staff' }), 'staff sign-in tab');
  await type(page, page.locator('#mv-identifier'), 'identifier', 'e2e.doctor@test.mv');
  await type(page, page.locator('#mv-secret'), 'password', PASSWORD);
  await press(page, page.getByRole('button', { name: 'Sign in' }), 'Sign in');
  await expect(page.getByAltText('Authenticator QR code')).toBeVisible();
  const secret = (await page.locator('code').first().textContent()).trim();
  await type(page, page.locator('input[autocomplete="one-time-code"]'), 'authenticator code', generateSync({ secret }));
  await press(page, page.getByRole('button', { name: 'Turn on two-step verification' }), 'turn on 2-step');
  await press(page, page.getByLabel('I have saved my recovery codes'), 'saved codes', 'Space');
  await press(page, page.getByRole('button', { name: 'Continue' }), 'Continue');
  await page.waitForURL('**/doctor/dashboard/**');
  await expect(page.getByRole('dialog', { name: 'Set your session PIN' })).toBeVisible();
  await type(page, page.getByRole('textbox', { name: 'Session PIN' }), 'session PIN', '482915');
  await press(page, page.getByRole('button', { name: 'Set session PIN' }), 'Set session PIN');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // The appointment's chart → the encounter.
  await page.goto(`/doctor/patients/${patient.id}/?appointmentId=${appt.id}`);
  await press(page, page.getByRole('button', { name: `Start encounter for ${patient.fullName}` }), 'Start encounter');
  await page.waitForURL('**/encounters/**');
  const encounterId = page.url().match(/encounters\/([0-9a-f-]{36})/)[1];

  // 1 Review: allergy outcome (a radio group: arrows within, Space to choose).
  await expect(page.getByText(`Allergies not yet assessed for ${patient.fullName}`)).toBeVisible();
  await press(page, page.getByRole('radio', { name: 'No known allergies' }), 'No known allergies', 'Space');
  await press(page, page.getByRole('button', { name: 'Record allergy review' }), 'Record allergy review');
  await expect(page.getByText('Confirmed in this encounter at')).toBeVisible();
  const meds = page.getByRole('button', { name: 'Confirm current medicines' });
  if (await meds.waitFor({ timeout: 3_000 }).then(() => true, () => false)) {
    await press(page, meds, 'Confirm current medicines');
    await expect(page.getByText('Confirmed in this encounter', { exact: true })).toBeVisible();
  }
  await press(page, page.getByRole('button', { name: 'Next: Record' }), 'Next: Record');

  // 2 Record.
  await type(page, page.getByLabel(/Chief complaint/), 'chief complaint', 'Sore throat and fever for two days');
  await press(page, page.getByRole('button', { name: 'Next: Decide' }), 'Next: Decide');

  // 3 Decide: coded diagnosis from the combobox (type, ArrowDown, Enter) and the plan.
  await press(page, page.getByRole('button', { name: 'Add diagnosis' }), 'Add diagnosis');
  await type(page, page.getByRole('combobox').first(), 'diagnosis search', 'J06');
  await expect(page.getByRole('option', { name: /J06\.9/ })).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await type(page, page.getByLabel(/^Plan/), 'plan', 'Fluids, rest; review if not better in 3 days');
  await press(page, page.getByRole('button', { name: 'Next: Sign' }), 'Next: Sign');

  // 4 Sign (step-up by keyboard if the server asks).
  await press(page, page.getByRole('button', { name: 'Sign encounter' }), 'Sign encounter');
  const dialog = page.getByRole('dialog', { name: "Confirm it's you" });
  if (await dialog.waitFor({ timeout: 5_000 }).then(() => true, () => false)) {
    await type(page, dialog.getByLabel('Password'), 'step-up password', PASSWORD);
    await type(page, dialog.getByLabel('Authenticator code or recovery code'), 'step-up code', generateSync({ secret }));
    await press(page, dialog.getByRole('button', { name: 'Confirm' }), 'step-up Confirm');
  }
  await expect(page.getByRole('heading', { name: 'Signed — version 1' })).toBeVisible();
  expect(await db.encounter.findUniqueOrThrow({ where: { id: encounterId }, select: { status: true } })).toEqual({ status: 'SIGNED' });
  expect(unfocusable).toEqual([]);
});
