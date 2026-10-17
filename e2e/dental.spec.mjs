// Phase 10e browser gate (brief §7.3 acceptance "E2E journey"): a dentist's encounter opens in the
// DENTISTRY workspace → history keyed to a tooth, swelling with trismus raises the escalation
// banner → positive habits make the oral cancer / OSMF screen mandatory → medical flags (INR
// banner) and weight → odontogram (caries found, restoration planned; FDI / Universal) →
// periodontal chart by fast keyboard entry → coded diagnosis → procedure with local
// anaesthetic (the visit total previewed; above the maximum it cannot be saved) → Dental Rx →
// follow-up → signed, PDF rendered → the patient sees the plan by tooth and the instructions.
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

const MAIL = process.env.E2E_MAIL || process.env.E2E_MAILPIT || 'http://127.0.0.1:8025';
const PASSWORD = process.env.SEED_USER_PASSWORD;
const PIN = process.env.SEED_USER_PIN;
const db = new PrismaClient({ datasources: { db: { url: process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL } } });
const CODE = { system: 'ICD10', code: 'K02.1', version: 'e2e', display: 'Caries of dentine' };

let patient;
let dentist;
let appt;
let ctx;
let page;
let totpSecret;
let encounterId;
let rxId;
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

const group = (name) => page.getByRole('group', { name });
const choose = async (name, option) => group(name).getByText(option, { exact: true }).click();

test.beforeAll(async ({ browser }) => {
  if (!PASSWORD || !PIN) throw new Error('SEED_USER_PASSWORD / SEED_USER_PIN must be set in backend/.env');
  patient = await db.patient.findFirstOrThrow({ where: { user: { email: 'e2e.patient@test.mv' } }, select: { id: true, fullName: true, userId: true } });
  dentist = await db.doctor.findFirstOrThrow({ where: { user: { email: 'e2e.dentist@test.mv' } }, select: { id: true, userId: true, hospitalId: true } });
  await db.patientAllergy.updateMany({
    where: { patientId: patient.id, active: true },
    data: { active: false, inactivatedBy: dentist.userId, inactivatedAt: new Date(), inactivatedReason: 'e2e reset' },
  });
  await db.patient.update({ where: { id: patient.id }, data: { allergyStatus: 'NOT_YET_ASSESSED', allergyStatusRecordedAt: null, allergyStatusRecordedBy: null } });
  await db.terminologyConcept.upsert({
    where: { system_code_version: { system: CODE.system, code: CODE.code, version: CODE.version } },
    update: { active: true, display: CODE.display },
    create: CODE,
  });
  // Second-level jitter: a rerun soon after must not reuse the doctor's slot (unique doctor + start).
  const startsAt = new Date(Math.floor((Date.now() - 3_600_000 - Math.floor(Math.random() * 1500) * 1000) / 1000) * 1000);
  appt = await db.appointment.create({
    data: { patientId: patient.id, doctorId: dentist.id, hospitalId: dentist.hospitalId, startsAt, endsAt: new Date(startsAt.getTime() + 1_800_000), status: 'confirmed', reason: 'E2E dentistry' },
  });
  const grant = await db.consentGrant.create({
    data: {
      patientId: patient.id,
      granteeUserId: dentist.userId,
      categories: ['DEMOGRAPHICS', 'ENCOUNTERS', 'DIAGNOSES', 'PRESCRIPTIONS', 'DENTAL', 'CLINICAL_PHOTOS', 'DOCUMENTS'],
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
  await page.fill('#mv-identifier', 'e2e.dentist@test.mv');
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

  await page.goto(`/doctor/patients/${patient.id}/?appointmentId=${appt.id}`);
  await page.getByRole('button', { name: `Start encounter for ${patient.fullName}` }).click();
  await page.waitForURL('**/encounters/**');
  encounterId = page.url().match(/encounters\/([0-9a-f-]{36})/)[1];
});

test.afterAll(async () => {
  for (const g of await db.consentGrant.findMany({ where: { patientId: patient.id, granteeUserId: dentist.userId, revokedAt: null }, select: { id: true } })) {
    await db.consentGrant.update({ where: { id: g.id }, data: { revokedAt: new Date(), revokedBy: patient.userId, revokeReason: 'e2e done' } });
    await db.consentEvent.create({ data: { grantId: g.id, patientId: patient.id, type: 'REVOKED', actorUserId: patient.userId, details: { source: 'e2e' } } });
  }
  await ctx?.close();
  await db.$disconnect();
});

test('Gate 10e: history keyed to a tooth, space-infection escalation, habits make the OSMF screen mandatory, medical flags', async () => {
  test.setTimeout(240_000);
  expect((await db.encounter.findUniqueOrThrow({ where: { id: encounterId } })).workspace).toBe('DENTISTRY');
  await expect(page.getByRole('button', { name: '5. Odontogram' })).toBeVisible();
  await page.getByText('No known allergies', { exact: true }).click();
  await page.getByRole('button', { name: 'Record allergy review' }).click();
  await expect(page.getByText('Confirmed in this encounter at')).toBeVisible();
  await page.getByRole('button', { name: 'Confirm current medicines' }).click();
  await expect(page.getByText('Confirmed in this encounter', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Next: Dental history' }).click();
  await page.getByLabel(/^Chief complaint/).fill('Pain and swelling around the upper right back tooth');
  await page.getByRole('button', { name: 'Add teeth concerned row' }).click();
  await group('Teeth concerned — row 1').getByRole('combobox', { name: /^Tooth \(FDI\)/ }).selectOption('16');
  await choose(/^Swelling/, 'Yes');
  await choose(/^Trismus/, 'Yes');
  await expect(page.getByRole('alert').filter({ hasText: 'Escalate:' })).toContainText('possible spreading (fascial space) infection');
  await page.getByLabel(/^Escalation taken/).fill('Airway clear; same-day referral to oral and maxillofacial surgery');
  await axe(page, 'dental history with escalation banner');

  await page.getByRole('button', { name: 'Next: Habits & mucosa' }).click();
  await choose(/^Tobacco, areca nut and alcohol/, 'Present');
  await expect(page.getByText(/Mouth opening \(inter-incisal\)/)).toBeVisible();
  await page.getByRole('button', { name: 'Add habits row' }).click();
  const h = group('Habits — row 1');
  await h.getByRole('combobox', { name: /^Product/ }).selectOption('GUTKHA');
  await h.getByRole('combobox', { name: /^Current or past/ }).selectOption('CURRENT');
  await h.getByLabel(/^Per day/).fill('5');
  await h.getByLabel(/^Years of use/).fill('10');
  await h.getByLabel(/^Where the quid is kept/).fill('Left lower buccal sulcus');
  await choose(/^Oral mucosa/, 'No abnormality');
  await choose(/^Mucosal blanching/, 'No');
  await choose(/^Palpable fibrous bands/, 'No');
  await page.getByLabel(/^Mouth opening/).fill('42');
  await page.getByLabel(/^Tongue protrusion/).fill('28');
  await axe(page, 'dental habits and mucosal screen');

  await page.getByRole('button', { name: 'Next: Medical history' }).click();
  await choose(/^Anticoagulant or antiplatelet/, 'Yes');
  await page.getByLabel(/^Which/).fill('Warfarin');
  await page.getByLabel(/^Latest INR/).fill('3.8');
  await expect(page.getByRole('alert').filter({ hasText: 'INR 3.8 (above 3.5) — extraction warning' })).toBeVisible();
  await page.getByLabel(/^Weight/).fill('70');
  await axe(page, 'dental medical history');
});

test('Gate 10e: odontogram (found and planned, two notations) and periodontal chart by fast entry', async () => {
  test.setTimeout(240_000);
  await page.getByRole('button', { name: 'Next: Odontogram' }).click();
  const chart = page.getByRole('region', { name: /^Odontogram/ });
  await chart.getByRole('button', { name: 'New permanent chart' }).click();
  await chart.getByRole('button', { name: /^Tooth 16, upper right first molar \(FDI 16\)/ }).click();
  await chart.getByLabel('ICDAS code').selectOption('5');
  await chart.getByRole('button', { name: 'Add to tooth' }).click();
  await chart.getByLabel('Finding or treatment').selectOption('RESTORATION');
  await chart.getByLabel('State').selectOption('PLANNED');
  await chart.getByLabel('Material').selectOption('COMPOSITE');
  await chart.getByRole('button', { name: 'Add to tooth' }).click();
  // Every tooth links to its radiographs and photographs.
  const xray = await sharp({ create: { width: 600, height: 400, channels: 3, background: '#7a7a7a' } }).jpeg().toBuffer();
  await chart.getByLabel('File', { exact: true }).setInputFiles({ name: 'iopa-16.jpg', mimeType: 'image/jpeg', buffer: xray });
  await chart.getByRole('button', { name: 'Save image of tooth 16' }).click();
  await expect(chart.getByText('Radiograph saved for tooth 16.')).toBeVisible();
  expect(await db.clinicalImage.count({ where: { encounterId, toothFdi: 16, imageType: 'RADIOGRAPH' } })).toBe(1);
  // The tooth lists every radiograph of it for this patient, including earlier runs' visits.
  const ofTooth = await db.clinicalImage.count({ where: { patientId: patient.id, toothFdi: 16, imageType: 'RADIOGRAPH' } });
  await expect(chart.getByRole('img', { name: /^Radiograph, tooth 16, / })).toHaveCount(ofTooth);
  await chart.getByRole('button', { name: 'Save odontogram' }).click();
  await expect(chart.getByText('Odontogram saved.')).toBeVisible();
  await expect(chart.getByRole('button', { name: /^Tooth 16, .*Caries ICDAS 5 — occlusal \/ incisal; Restoration composite — occlusal \/ incisal \(planned\)/ })).toBeVisible();
  await chart.getByText('Universal', { exact: true }).click();
  await expect(chart.getByRole('button', { name: /^Tooth 3, upper right first molar \(FDI 16\)/ })).toBeVisible();
  await chart.getByText('FDI', { exact: true }).click();
  const v = await db.dentalOdontogramVersion.findUniqueOrThrow({ where: { encounterId } });
  expect(v.content.teeth[0]).toMatchObject({ tooth: 16, items: [{ code: 'CARIES', icdas: 5 }, { code: 'RESTORATION', state: 'PLANNED' }] });
  await axe(page, 'dental odontogram');

  await page.getByRole('button', { name: 'Next: Periodontal chart' }).click();
  await page.getByLabel(/^Radiographic bone loss/).fill('30');
  await page.getByLabel(/^Teeth lost to periodontitis/).fill('0');
  const perio = page.getByRole('region', { name: 'Periodontal chart' });
  await perio.getByLabel('Tooth 16 MB probing depth (mm)').click();
  await page.keyboard.type('6b354b2');
  await expect(perio.getByLabel('Tooth 16 MB probing depth (mm)')).toHaveValue('6');
  await expect(perio.getByLabel('Tooth 16 DB probing depth (mm)')).toHaveValue('5');
  await expect(perio.getByRole('button', { name: 'Tooth 16 MB bleeding on probing' })).toHaveAttribute('aria-pressed', 'true');
  await expect(perio.getByRole('button', { name: 'Tooth 16 ML bleeding on probing' })).toHaveAttribute('aria-pressed', 'true');
  await perio.getByLabel('Tooth 16 MB recession (mm, negative for overgrowth)').fill('2');
  await perio.getByRole('button', { name: 'Save periodontal chart' }).click();
  await expect(perio.getByText('Periodontal chart saved.')).toBeVisible();
  // 2 of the 5 probed sites bleed; worst interdental CAL 6 + 2 = 8 mm.
  await expect(perio.getByText(/Bleeding on probing 40 %/)).toContainText('worst interdental CAL 8 mm');
  await expect(perio.getByText(/^Stage: III/)).toBeVisible();
  await axe(page, 'dental periodontal chart');
});

test('Gate 10e: diagnosis, procedure with the LA preview and hard stop, Dental Rx, follow-up, sign', async () => {
  test.setTimeout(300_000);
  await page.getByRole('button', { name: 'Next: Diagnosis & plan' }).click();
  await page.getByRole('button', { name: 'Add diagnosis' }).click();
  await page.getByRole('combobox').first().fill('K02');
  await page.getByRole('option', { name: /K02\.1/ }).click();

  await page.getByRole('button', { name: 'Next: Procedures' }).click();
  const proc = page.getByRole('region', { name: 'Procedures' });
  await proc.getByLabel(/^Teeth \(FDI/).fill('16');
  await proc.getByLabel(/^Consent reference/).fill('CF-E2E-0001');
  await proc.getByRole('button', { name: 'occlusal / incisal', exact: true }).click();
  await proc.getByLabel(/^Material/).selectOption('COMPOSITE');
  await proc.getByRole('button', { name: 'Local anaesthetic given' }).click();
  await proc.getByLabel(/^Cartridges/).fill('12');
  await proc.getByLabel(/^Cartridge volume/).fill('2.2');
  // 12 × 2.2 mL × 20 mg/mL = 528 mg of min(7 × 70, 500) = 490 mg: cannot be saved.
  await expect(proc.getByText(/With this procedure: Local anaesthetic above the maximum for 70 kg/)).toBeVisible();
  await expect(proc.getByRole('button', { name: 'Save procedure' })).toBeDisabled();
  await proc.getByLabel(/^Cartridges/).fill('2');
  await expect(proc.getByText(/With this procedure: Local anaesthetic 18 % of the maximum for 70 kg/)).toBeVisible();
  await proc.getByRole('button', { name: 'Save procedure' }).click();
  await expect(proc.getByText('Restoration recorded.')).toBeVisible();
  await expect(proc.getByText(/Restoration 16 \(O_I\) · LA 88 mg · consent CF-E2E-0001/)).toBeVisible();
  await axe(page, 'dental procedures with LA');

  await page.getByRole('button', { name: 'Next: Dental Rx' }).click();
  await page.getByLabel(/^Post-operative instructions/).fill('Do not eat for one hour; avoid very hot drinks today');
  await page.getByLabel(/^Oral hygiene instructions/).fill('Brush twice daily with a soft brush; floss at night');
  const rx = page.getByRole('region', { name: `Dental prescription for ${patient.fullName}` });
  await rx.getByLabel('Medicine (generic name)').fill('Chlorhexidine mouthwash');
  await rx.getByLabel('Strength').fill('0.2%');
  await rx.getByLabel('Times a day').fill('2');
  await rx.getByLabel('Days', { exact: true }).fill('7');
  await rx.getByLabel('Instructions').fill('Rinse 10 mL for one minute after brushing');
  await rx.getByRole('button', { name: 'Check safety' }).click();
  await expect(rx.getByText('Interaction screening limited')).toBeVisible();
  for (const box of await rx.getByRole('alert').getByRole('textbox').all()) await box.fill('Reviewed with the patient; appropriate here');
  await rx.getByRole('button', { name: `Issue prescription for ${patient.fullName}` }).click();
  await stepUpIfAsked(page);
  await expect(rx.getByText(/^Issued RX-/)).toBeVisible();
  rxId = (await rx.getByText(/^Issued RX-/).textContent()).match(/RX-[0-9A-F]+/)[0];
  const issued = await db.prescription.findUniqueOrThrow({ where: { id: rxId } });
  expect(issued.template).toBe('DENTAL');
  expect(issued.templateData).toMatchObject({ teeth: [16], procedures: ['Restoration 16 (O_I)'], oralHygiene: 'Brush twice daily with a soft brush; floss at night' });

  await page.getByRole('button', { name: 'Next: Follow-up' }).click();
  await page.getByLabel('Due date').fill(new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10));
  await page.getByLabel('Purpose').fill('Review the restoration and the swelling');
  await axe(page, 'dental follow-up');

  await page.getByRole('button', { name: 'Next: Sign' }).click();
  await page.getByRole('button', { name: 'Sign encounter' }).click();
  await stepUpIfAsked(page);
  await expect(page.getByRole('heading', { name: 'Signed — version 1' })).toBeVisible();
  const p = await db.dentalProcedure.findFirstOrThrow({ where: { encounterId } });
  expect(Number(p.laTotalMg)).toBe(88);
  await expect
    .poll(async () => db.clinicalDocument.count({ where: { OR: [{ generatedKind: 'GENERAL_RX', sourceId: rxId }, { generatedKind: 'ENCOUNTER_SUMMARY', sourceId: encounterId }] } }), { timeout: 60_000 })
    .toBe(2);
});

test('Gate 10e: the patient sees the plan by tooth, the instructions and the next visit', async ({ browser }) => {
  test.setTimeout(180_000);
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
  await p.goto('/patient/dental/');
  await expect(p.getByRole('heading', { name: 'My dental care' })).toBeVisible();
  await expect(p.getByRole('region', { name: 'My treatment plan' })).toContainText('Tooth 16 (upper right first molar): Restoration composite — occlusal / incisal');
  await expect(p.getByText('Brush twice daily with a soft brush; floss at night')).toBeVisible();
  await expect(p.getByText(/Review the restoration and the swelling/)).toBeVisible();
  await axe(p, 'patient dental page');
  await pctx.close();
});

test('Gate 10e: the new dentistry screens have 0 serious/critical axe violations', () => {
  expect(axeFindings).toEqual([]);
});
