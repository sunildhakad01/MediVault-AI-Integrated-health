// Phase 10a browser gate (brief §7.1 acceptance): a dietitian's encounter opens in the
// NUTRITION workspace → intake with 24-hour recall and Indian dietary pattern →
// anthropometry with BMI on Asian-Indian cut-offs → an eating-disorder concern locks the
// weight-loss plan until a decision is recorded, and a goal below BMI 18.5 is refused → the
// plan is published (v n), changed with a reason (v n+1, the earlier version intact and
// diffable) → the encounter is signed → the Hindi plan PDF embeds Devanagari → the patient
// sees the plan and logs weight (patient-reported). axe on every new screen.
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

let patient;
let dietitian;
let appt;
let ctx;
let page;
let totpSecret;
let encounterId;
let planId;
let publishedNo;
const axeFindings = [];

test.describe.configure({ mode: 'serial' });

async function axe(p, label) {
  const r = await new AxeBuilder({ page: p }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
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
  dietitian = await db.doctor.findFirstOrThrow({ where: { user: { email: 'e2e.dietitian@test.mv' } }, select: { id: true, userId: true, hospitalId: true } });
  // Allergies never assessed (entries are inactivated, never deleted).
  await db.patientAllergy.updateMany({
    where: { patientId: patient.id, active: true },
    data: { active: false, inactivatedBy: dietitian.userId, inactivatedAt: new Date(), inactivatedReason: 'e2e reset' },
  });
  await db.patient.update({ where: { id: patient.id }, data: { allergyStatus: 'NOT_YET_ASSESSED', allergyStatusRecordedAt: null, allergyStatusRecordedBy: null } });
  const startsAt = new Date(Math.floor(Date.now() / 60_000) * 60_000 - 7_200_000);
  appt = await db.appointment.create({
    data: { patientId: patient.id, doctorId: dietitian.id, hospitalId: dietitian.hospitalId, startsAt, endsAt: new Date(startsAt.getTime() + 1_800_000), status: 'confirmed', reason: 'E2E nutrition' },
  });
  const grant = await db.consentGrant.create({
    data: {
      patientId: patient.id,
      granteeUserId: dietitian.userId,
      categories: ['DEMOGRAPHICS', 'ENCOUNTERS', 'DIAGNOSES', 'NUTRITION', 'DOCUMENTS'],
      purpose: 'TREATMENT',
      sourceAppointmentId: appt.id,
      validUntil: new Date(Date.now() + 3_600_000),
      grantedBy: patient.userId,
    },
  });
  await db.consentEvent.create({ data: { grantId: grant.id, patientId: patient.id, type: 'GRANTED', actorUserId: patient.userId, details: { source: 'e2e' } } });

  ctx = await browser.newContext();
  page = await ctx.newPage();
  await page.goto('/login/?as=staff');
  await page.getByRole('button', { name: 'Doctor & hospital staff' }).click();
  await page.fill('#mv-identifier', 'e2e.dietitian@test.mv');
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
  for (const g of await db.consentGrant.findMany({ where: { patientId: patient.id, granteeUserId: dietitian.userId, revokedAt: null }, select: { id: true } })) {
    await db.consentGrant.update({ where: { id: g.id }, data: { revokedAt: new Date(), revokedBy: patient.userId, revokeReason: 'e2e done' } });
    await db.consentEvent.create({ data: { grantId: g.id, patientId: patient.id, type: 'REVOKED', actorUserId: patient.userId, details: { source: 'e2e' } } });
  }
  await ctx?.close();
  await db.$disconnect();
});

test('Gate 10a: intake, anthropometry and screening in the NUTRITION workspace', async () => {
  test.setTimeout(240_000);
  await page.goto(`/doctor/patients/${patient.id}/?appointmentId=${appt.id}`);
  await page.getByRole('button', { name: `Start encounter for ${patient.fullName}` }).click();
  await page.waitForURL('**/encounters/**');
  encounterId = page.url().match(/encounters\/([0-9a-f-]{36})/)[1];
  expect((await db.encounter.findUniqueOrThrow({ where: { id: encounterId } })).workspace).toBe('NUTRITION');
  await expect(page.getByRole('button', { name: '2. Intake & history' })).toBeVisible();

  // Review: allergies and medicines.
  await page.getByText('No known allergies', { exact: true }).click();
  await page.getByRole('button', { name: 'Record allergy review' }).click();
  await expect(page.getByText('Confirmed in this encounter at')).toBeVisible();
  await page.getByRole('button', { name: 'Confirm current medicines' }).click();
  await expect(page.getByText('Confirmed in this encounter', { exact: true })).toBeVisible();

  // Intake & history.
  await page.getByRole('button', { name: 'Next: Intake & history' }).click();
  await page.getByLabel(/Reason for referral/).fill('Weight management; family history of diabetes');
  await page.getByRole('button', { name: 'Weight loss', exact: true }).click();
  await page.getByRole('button', { name: 'Add breakfast' }).click();
  await page.getByLabel('Food').first().fill('Aloo paratha');
  await page.getByLabel('Quantity').first().fill('2');
  await page.getByLabel('Unit').first().selectOption('roti');
  await page.getByText('Jain', { exact: true }).click();
  await page.getByText('Sedentary', { exact: true }).click();
  await page.getByLabel(/Who decides and cooks/).fill('Mother cooks for the family');
  await axe(page, 'nutrition intake');

  // Anthropometry: BMI on Asian-Indian cut-offs, WHR computed.
  await page.getByRole('button', { name: 'Next: Anthropometry' }).click();
  await page.getByRole('spinbutton', { name: /^Weight/ }).fill('82');
  await page.getByLabel(/^Height/).fill('165');
  await page.getByLabel(/^Waist circumference/).fill('94');
  await page.getByLabel(/^Hip circumference/).fill('104');
  await expect(page.getByText('30.1 kg/m²')).toBeVisible();
  await expect(page.getByText(/obese — Asian-Indian cut-offs: overweight ≥ 23, obesity ≥ 25/)).toBeVisible();
  await expect(page.getByText('0.9', { exact: true })).toBeVisible();
  await axe(page, 'nutrition anthropometry');

  // Screening: an eating-disorder concern.
  await page.getByRole('button', { name: 'Next: Screening' }).click();
  await page.getByRole('button', { name: 'Restrictive eating concern', exact: true }).click();
  await expect(page.getByText(/Decision after an eating-disorder concern/)).toBeVisible();

  // Analysis: TDEE computed (female, 40 y, 82 kg, 165 cm, sedentary).
  await page.getByRole('button', { name: 'Next: Analysis' }).click();
  await expect(page.getByText(/^\d{4} kcal\/day$/).first()).toBeVisible();
  await axe(page, 'nutrition analysis');
});

test('Gate 10a: guards and lockout, publish v n, change with a reason to v n+1', async () => {
  test.setTimeout(240_000);
  await page.getByRole('button', { name: 'Next: Diet plan' }).click();
  const builder = page.getByRole('region', { name: `Diet plan for ${patient.fullName}` });
  await expect(builder).toBeVisible();
  await builder.getByLabel('Energy (kcal/day)').fill('1300');
  await builder.getByLabel('Goal weight (kg)').fill('45');
  // A plan from an earlier run already has breakfast; a new patient's plan does not.
  const addBreakfast = builder.getByRole('button', { name: 'Add breakfast' });
  if (await addBreakfast.count()) await addBreakfast.click();
  await builder.getByLabel('Food').first().fill('पोहा');
  await builder.getByLabel('Alternatives (comma-separated)').first().fill('उपमा, इडली');
  await builder.getByText('हिन्दी', { exact: true }).click();
  await builder.getByRole('button', { name: 'Save draft' }).click();
  await expect(builder.getByText(/goal weight below BMI 18.5 is not accepted \(minimum 50.4 kg\)/)).toBeVisible();
  await expect(builder.getByText(/eating-disorder concern is recorded/)).toBeVisible();
  await expect(builder.getByRole('button', { name: `Publish plan for ${patient.fullName}` })).toBeDisabled();
  await axe(page, 'diet plan builder (findings)');

  // Record the decision; fix the goal.
  await page.getByRole('button', { name: '4. Screening' }).click();
  await page.getByText('Continue with rationale', { exact: true }).click();
  await page.getByLabel(/Rationale for continuing/).fill('Assessed with psychiatry; gradual supervised loss agreed with the patient');
  await page.getByRole('button', { name: '6. Diet plan' }).click();
  await builder.getByLabel('Goal weight (kg)').fill('60');
  await builder.getByRole('button', { name: 'Save draft' }).click();
  await expect(builder.getByRole('alert')).toHaveCount(0);
  // With a plan from an earlier run this is already a later version, which needs a reason.
  const why = builder.getByLabel('Why the plan changed');
  if (await why.count()) await why.fill('Plan reviewed at this visit');
  await builder.getByRole('button', { name: `Publish plan for ${patient.fullName}` }).click();
  await stepUpIfAsked(page);
  const first = builder.getByText(/^Version (\d+) published/);
  await expect(first).toBeVisible();
  publishedNo = Number((await first.textContent()).match(/Version (\d+)/)[1]);

  // A change is a new version with a reason; the earlier one stays.
  await builder.getByLabel('Energy (kcal/day)').fill('1400');
  await builder.getByRole('button', { name: 'Save draft' }).click();
  await builder.getByLabel('Why the plan changed').fill('Energy raised after reported fatigue');
  await builder.getByRole('button', { name: `Publish plan for ${patient.fullName}` }).click();
  await expect(builder.getByText(`Version ${publishedNo + 1} published`, { exact: false })).toBeVisible();
  const plan = await db.nutritionDietPlan.findFirstOrThrow({ where: { patientId: patient.id, hospitalId: dietitian.hospitalId } });
  planId = plan.id;
  const earlier = await db.nutritionDietPlanVersion.findFirstOrThrow({ where: { planId, versionNo: publishedNo } });
  expect(earlier.status).toBe('SUPERSEDED');
  expect(earlier.content.targets.energyKcal).toBe(1300);
  await builder.getByRole('button', { name: `Changes in plan version ${publishedNo + 1}` }).click();
  await expect(builder.getByText('energyKcal: changed (1300 → 1400)')).toBeVisible();
});

test('Gate 10a: sign the encounter; the Hindi plan PDF embeds Devanagari', async () => {
  test.setTimeout(180_000);
  await page.getByRole('button', { name: 'Next: Sign' }).click();
  await page.getByRole('button', { name: 'Sign encounter' }).click();
  await stepUpIfAsked(page);
  await expect(page.getByRole('heading', { name: 'Signed — version 1' })).toBeVisible();
  await axe(page, 'nutrition signed');
  await expect
    .poll(async () => db.clinicalDocument.count({ where: { generatedKind: 'DIET_PLAN', sourceId: planId, sourceVersion: { in: [publishedNo, publishedNo + 1] } } }), { timeout: 60_000 })
    .toBe(2);
});

test('Gate 10a: the patient sees the plan, logs weight (patient-reported) and has the Hindi PDF', async ({ browser }) => {
  test.setTimeout(150_000);
  const pctx = await browser.newContext();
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
  await p.goto('/patient/diet-plan/');
  await expect(p.getByText(`Version ${publishedNo + 1}`, { exact: false })).toBeVisible();
  await expect(p.getByRole('cell', { name: 'पोहा' })).toBeVisible();
  await expect(p.getByRole('cell', { name: 'उपमा, इडली' })).toBeVisible();
  await axe(p, 'patient diet plan');
  await p.getByLabel('Weight (kg)').fill('81');
  await p.getByLabel(/How well did you follow/).fill('7');
  await p.getByRole('button', { name: 'Save' }).click();
  await expect(p.getByText('Saved — your dietitian will see it marked as reported by you.')).toBeVisible();
  const logged = await db.clinicalObservation.findFirstOrThrow({ where: { patientId: patient.id, provenance: 'P4_PATIENT_REPORTED', code: '29463-7' }, orderBy: { createdAt: 'desc' } });
  expect(Number(logged.valueNumeric)).toBe(81);

  // The newest plan PDF, through the patient's own session: Devanagari font embedded.
  const doc = await db.clinicalDocument.findFirstOrThrow({ where: { generatedKind: 'DIET_PLAN', sourceId: planId, sourceVersion: publishedNo + 1 } });
  const res = await p.request.get(`/api/v1/records/${doc.id}/file/`);
  expect(res.status()).toBe(200);
  const pdf = (await res.body()).toString('latin1');
  expect(pdf.startsWith('%PDF-')).toBe(true);
  expect(pdf).toMatch(/NotoSansDevanagari/);
  await pctx.close();
});

test('Gate 10a: the new nutrition screens have 0 serious/critical axe violations', () => {
  expect(axeFindings).toEqual([]);
});
