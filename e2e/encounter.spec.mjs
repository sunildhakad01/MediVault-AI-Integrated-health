// Phase 9 browser gate (brief §6 Gate 9): the General template end to end. The doctor opens
// the appointment → patient summary → records complaint and vitals → coded diagnosis →
// prescription with an allergy hard stop overridden with a reason → signs (step-up) → the
// encounter summary PDF is generated → the patient sees it → an amendment creates version 2
// with a reason and version 1 stays viewable.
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

// One fixture concept so coded entry can be exercised before the human-supplied ICD-10 file is
// imported (§4); it is marked as an E2E fixture version.
const CODE = { system: 'ICD10', code: 'J06.9', version: 'e2e-fixture', display: 'Acute upper respiratory infection, unspecified' };

let patient;
let doctor;
let appt;
let ctx;
let page;
let totpSecret;
const axeFindings = [];

/** WCAG 2.1 A + AA (the Gate 8 rule set) on the screen as it is now. */
async function axe(p, label) {
  const r = await new AxeBuilder({ page: p }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  for (const v of r.violations.filter((x) => x.impact === 'serious' || x.impact === 'critical'))
    axeFindings.push(`${label}: ${v.id} (${v.nodes.length}) ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`);
}

test.describe.configure({ mode: 'serial' });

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

/** Answers the step-up prompt if the server asks for a fresh confirmation. */
async function stepUpIfAsked(p) {
  const dialog = p.getByRole('dialog', { name: "Confirm it's you" });
  if (await dialog.isVisible({ timeout: 2000 }).catch(() => false)) {
    await dialog.getByLabel('Password').fill(PASSWORD);
    await dialog.getByLabel('Authenticator code or recovery code').fill(generateSync({ secret: totpSecret }));
    await dialog.getByRole('button', { name: 'Confirm' }).click();
  }
}

test.beforeAll(async ({ browser }) => {
  if (!PASSWORD || !PIN) throw new Error('SEED_USER_PASSWORD / SEED_USER_PIN must be set in backend/.env');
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
  // A fresh appointment for this run (one encounter per appointment).
  const startsAt = new Date(Math.floor(Date.now() / 60_000) * 60_000 - 3_600_000);
  appt = await db.appointment.create({
    data: { patientId: patient.id, doctorId: doctor.id, hospitalId: doctor.hospitalId, startsAt, endsAt: new Date(startsAt.getTime() + 1_800_000), status: 'confirmed', reason: 'E2E encounter' },
  });
  const grant = await db.consentGrant.create({
    data: {
      patientId: patient.id,
      granteeUserId: doctor.userId,
      categories: ['DEMOGRAPHICS', 'ENCOUNTERS', 'DIAGNOSES', 'PRESCRIPTIONS', 'LAB', 'DOCUMENTS'],
      purpose: 'TREATMENT',
      sourceAppointmentId: appt.id,
      validUntil: new Date(Date.now() + 3_600_000),
      grantedBy: patient.userId,
    },
  });
  await db.consentEvent.create({ data: { grantId: grant.id, patientId: patient.id, type: 'GRANTED', actorUserId: patient.userId, details: { source: 'e2e' } } });

  // Doctor signs in and enrols TOTP afresh (e2e-seed resets it).
  await db.mfaFactor.updateMany({ where: { userId: doctor.userId, disabledAt: null }, data: { disabledAt: new Date() } });
  await db.recoveryCode.updateMany({ where: { userId: doctor.userId, usedAt: null }, data: { usedAt: new Date() } });
  await db.user.update({ where: { userId: doctor.userId }, data: { sessionPinHash: null } });
  ctx = await browser.newContext();
  page = await ctx.newPage();
  await page.goto('/login/?as=staff');
  await page.getByRole('button', { name: 'Doctor & hospital staff' }).click();
  await page.fill('#mv-identifier', 'e2e.doctor@test.mv');
  await page.fill('#mv-secret', PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByAltText('Authenticator QR code')).toBeVisible();
  totpSecret = (await page.locator('code').first().textContent()).trim();
  await page.locator('input[autocomplete="one-time-code"]').fill(generateSync({ secret: totpSecret }));
  await page.getByRole('button', { name: 'Turn on two-step verification' }).click();
  await page.getByLabel('I have saved my recovery codes').check();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.waitForURL('**/doctor/dashboard/**');
  await page.getByRole('textbox', { name: 'Session PIN' }).fill('482915');
  await page.getByRole('button', { name: 'Set session PIN' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test.afterAll(async () => {
  for (const g of await db.consentGrant.findMany({ where: { patientId: patient.id, granteeUserId: doctor.userId, revokedAt: null }, select: { id: true } })) {
    await db.consentGrant.update({ where: { id: g.id }, data: { revokedAt: new Date(), revokedBy: patient.userId, revokeReason: 'e2e done' } });
    await db.consentEvent.create({ data: { grantId: g.id, patientId: patient.id, type: 'REVOKED', actorUserId: patient.userId, details: { source: 'e2e' } } });
  }
  await ctx?.close();
  await db.$disconnect();
});

let encounterId;
let rxId;

test('Gate 9: doctor completes, prescribes with an allergy override and signs a General encounter', async () => {
  test.setTimeout(240_000);
  await page.goto(`/doctor/patients/${patient.id}/?appointmentId=${appt.id}`);
  await page.getByRole('button', { name: `Start encounter for ${patient.fullName}` }).click();
  await page.waitForURL('**/encounters/**');
  encounterId = page.url().match(/encounters\/([0-9a-f-]{36})/)[1];
  await expect(page.getByTestId('patient-banner')).toContainText(patient.fullName);

  // 1 Review: allergies (never assessed → record them) and current medicines.
  await expect(page.getByText(`Allergies not yet assessed for ${patient.fullName}`)).toBeVisible();
  await axe(page, 'encounter review (allergy prompt)');
  await page.getByText('Has allergies', { exact: true }).click();
  await page.getByLabel('Substance').fill('Amoxicillin');
  await page.getByLabel('Reaction').fill('Hives');
  await page.getByRole('button', { name: 'Record allergy review' }).click();
  await expect(page.getByText('Confirmed in this encounter at')).toBeVisible();
  await page.getByRole('button', { name: 'Confirm current medicines' }).click();
  await expect(page.getByText('Confirmed in this encounter', { exact: true })).toBeVisible();

  // 2 Record: complaint and (optional) vitals; BMI is computed, not typed.
  await page.getByRole('button', { name: 'Next: Record' }).click();
  await page.getByLabel(/Chief complaint/).fill('Sore throat and fever for two days');
  await page.getByText('Vitals (optional unless marked)').click();
  await page.getByLabel(/^Weight/).fill('62');
  await page.getByLabel(/^Height/).fill('165');
  await expect(page.getByText('22.8 kg/m²')).toBeVisible();
  await axe(page, 'encounter record');

  // 3 Decide: coded diagnosis, plan, prescription with an allergy hard stop.
  await page.getByRole('button', { name: 'Next: Decide' }).click();
  await page.getByRole('button', { name: 'Add diagnosis' }).click();
  await page.getByRole('combobox').first().fill('J06');
  await page.getByRole('option', { name: /J06\.9/ }).click();
  await page.getByLabel(/^Plan/).fill('Fluids, rest; review if not better in 3 days');
  // Phase 11.11: an AI draft stays in its panel until the doctor inserts it; the field is then
  // marked AI-assisted and the signed version records it. (The AI answer is stubbed in the
  // browser: this checks the clinical boundary, not the model.)
  const draftText = 'Discuss warning signs: difficulty swallowing or breathing needs urgent review.';
  await page.route(/\/api\/v1\/ai\/query/, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: { response: `${draftText}\n\nClinical decision support only.`, draft: draftText, urgency: 'normal', disclaimer: 'Clinical decision support only.', confidence: 0.7, sources: [], citations: [], sessionId: null, blocked: false, blockReason: null, canAsk: [], degraded: false, contextIncluded: ['DEMOGRAPHICS'] } }),
    }),
  );
  await expect(page.getByRole('region', { name: 'AI draft — review before use' })).toBeVisible();
  await page.getByRole('button', { name: 'Draft with AI-Vaidya' }).click();
  await expect(page.getByRole('region', { name: 'AI draft', exact: true })).toContainText('warning signs');
  await expect(page.getByLabel(/^Plan/)).toHaveValue('Fluids, rest; review if not better in 3 days');
  await axe(page, 'encounter AI draft panel');
  await page.getByRole('combobox', { name: 'Insert into' }).selectOption({ label: 'Plan' });
  await page.getByRole('button', { name: 'Insert draft' }).click();
  await expect(page.getByLabel(/^Plan/)).toHaveValue(`Fluids, rest; review if not better in 3 days

${draftText}`);
  await expect(page.getByText('AI-assisted', { exact: true })).toBeVisible();
  await page.unroute(/\/api\/v1\/ai\/query/);
  await page.getByLabel('Medicine (generic name)').fill('Amoxicillin');
  await page.getByLabel('Strength').fill('500 mg');
  await page.getByLabel('Dose', { exact: true }).fill('500');
  await page.getByLabel('Times a day').fill('3');
  await page.getByLabel('Days', { exact: true }).fill('5');
  await page.getByRole('button', { name: 'Check safety' }).click();
  const stop = page.getByRole('alert').filter({ hasText: 'Hard stop' });
  await expect(stop).toContainText('matches the recorded allergy to Amoxicillin');
  await axe(page, 'encounter decide (diagnosis + prescription findings)');
  await stop.getByRole('textbox').fill('Tolerated amoxicillin since; hives were viral (allergist note)');
  await page.getByRole('button', { name: `Issue prescription for ${patient.fullName}` }).click();
  await stepUpIfAsked(page);
  await expect(page.getByText(/^Issued RX-/)).toBeVisible();
  rxId = (await page.getByText(/^Issued RX-/).textContent()).match(/RX-[0-9A-F]+/)[0];
  const override = await db.prescriptionOverride.findFirstOrThrow({ where: { prescriptionId: rxId } });
  expect(override).toMatchObject({ gate: 'ALLERGY', severity: 'hard_stop', actorUserId: doctor.userId });

  // 4 Sign (re-authenticated).
  await page.getByRole('button', { name: 'Next: Sign' }).click();
  await page.getByRole('button', { name: 'Sign encounter' }).click();
  await stepUpIfAsked(page);
  await expect(page.getByRole('heading', { name: 'Signed — version 1' })).toBeVisible();
  await axe(page, 'encounter signed');
  const enc = await db.encounter.findUniqueOrThrow({ where: { id: encounterId } });
  expect(enc).toMatchObject({ status: 'SIGNED', signedVersionNo: 1 });
  const aiSection = await db.encounterSection.findFirstOrThrow({ where: { encounterId, sectionKey: '_ai_assistance' } });
  expect(aiSection.content).toEqual({ fields: ['core.plan'] });

  // The worker renders the encounter summary and the prescription PDFs.
  await expect
    .poll(async () => db.clinicalDocument.count({ where: { OR: [{ generatedKind: 'ENCOUNTER_SUMMARY', sourceId: encounterId }, { generatedKind: 'GENERAL_RX', sourceId: rxId }] } }), { timeout: 60_000 })
    .toBe(2);
});

test('Gate 9: an amendment creates version 2 with a reason; version 1 stays viewable', async () => {
  test.setTimeout(180_000);
  await page.getByRole('button', { name: '3. Decide' }).click();
  await page.getByLabel(/^Plan/).fill('Fluids, rest; throat swab if fever persists beyond 3 days');
  await page.getByRole('button', { name: '4. Sign' }).click();
  await page.getByLabel('Reason for the amendment').fill('Investigation added after senior review');
  await page.getByRole('button', { name: 'Sign amendment' }).click();
  await stepUpIfAsked(page);
  await expect(page.getByRole('heading', { name: 'Signed — version 2' })).toBeVisible();
  const history = page.getByRole('region', { name: 'Version history' });
  await expect(history).toContainText('amended: Investigation added after senior review');
  await history.getByRole('button', { name: 'View version 2' }).click();
  await expect(history.getByRole('row', { name: /Plan/ })).toContainText('throat swab');
  await history.getByRole('button', { name: 'Hide version 2' }).click();
  await history.getByRole('button', { name: 'View version 1' }).click();
  await expect(history.getByRole('row', { name: /Plan/ })).toContainText('review if not better in 3 days');
  await axe(page, 'version history');
  await page.goto(`/doctor/patients/${patient.id}/`);
  await expect(page.getByRole('region', { name: 'Timeline' })).toContainText('General encounter');
  await axe(page, 'chart with timeline');
  await expect
    .poll(async () => db.clinicalDocument.count({ where: { generatedKind: 'ENCOUNTER_SUMMARY', sourceId: encounterId } }), { timeout: 60_000 })
    .toBe(2);
});

test('Gate 9: the patient sees the generated documents', async ({ browser }) => {
  test.setTimeout(120_000);
  const pctx = await browser.newContext();
  const p = await pctx.newPage();
  const t0 = new Date(Date.now() - 2000);
  await p.goto('/login/');
  await p.fill('#mv-identifier', 'e2e.patient@test.mv');
  await p.fill('#mv-secret', PIN);
  await p.getByRole('button', { name: 'Sign in' }).click();
  // A new device is asked for a one-time code; a known one goes straight in.
  const newDevice = p.getByText('This device is new');
  await Promise.race([newDevice.waitFor({ timeout: 60_000 }), p.waitForURL('**/patient/dashboard/**', { timeout: 60_000 })]);
  if (await newDevice.isVisible()) {
    await p.locator('input[autocomplete="one-time-code"]').fill(await otpFor('e2e.patient@test.mv', t0));
    await p.getByRole('button', { name: 'Verify' }).click();
  }
  await p.waitForURL('**/patient/dashboard/**', { timeout: 60_000 });
  // This run's documents, by id, through the patient's own session…
  const docs = await db.clinicalDocument.findMany({
    where: { OR: [{ generatedKind: 'ENCOUNTER_SUMMARY', sourceId: encounterId }, { generatedKind: 'GENERAL_RX', sourceId: rxId }] },
    select: { id: true, title: true },
  });
  expect(docs).toHaveLength(3);
  const mine = await (await p.request.get('/api/v1/records/?limit=100')).json();
  expect(mine.data.map((d) => d.id)).toEqual(expect.arrayContaining(docs.map((d) => d.id)));
  // …and on the patient's records screen.
  await p.goto('/patient/records/');
  for (const d of docs) await expect(p.getByText(d.title, { exact: true }).first()).toBeVisible();
  await expect(p.getByText(`Prescription ${rxId}`)).toBeVisible();
  await pctx.close();
});

test('Gate 9: the new clinical screens have 0 serious/critical axe violations', () => {
  expect(axeFindings).toEqual([]);
});
