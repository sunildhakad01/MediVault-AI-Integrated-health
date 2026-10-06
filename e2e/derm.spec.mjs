// Phase 10d browser gate (brief §7.2 acceptance "E2E journey"): a dermatologist's encounter opens
// in the DERMATOLOGY workspace → intake with the site pinned on the body map (genital view only
// on deliberate opening) → bedside signs with "not tested" → a lesion recorded on the map with
// its label → photographs against the lesion, genital photographs refused without explicit
// consent, comparison of two dated images → coded diagnosis opens PASI, computed from the grid →
// Dermatology Rx: topical with application sites, isotretinoin blocked until weight, pregnancy
// status and baseline tests are recorded → follow-up → signed, Rx PDF rendered; the patient sees
// where to apply each medicine, their photographs and keeps the hives diary.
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
const db = new PrismaClient({
  datasources: { db: { url: process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL } },
});
const CODE = { system: 'ICD10', code: 'L40.0', version: 'e2e', display: 'Psoriasis vulgaris' };

let patient;
let derm;
let appt;
let ctx;
let page;
let totpSecret;
let encounterId;
let lesionId;
let lesionLabel;
let rxId;
const axeFindings = [];

test.describe.configure({ mode: 'serial' });

async function axe(p, label) {
  const r = await new AxeBuilder({ page: p }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  for (const v of r.violations.filter((x) => x.impact === 'serious' || x.impact === 'critical'))
    axeFindings.push(
      `${label}: ${v.id} (${v.nodes.length}) ${v.nodes
        .map((n) => n.target.join(' '))
        .slice(0, 3)
        .join(' | ')}`,
    );
}

async function otpFor(address, after) {
  for (let i = 0; i < 40; i++) {
    const list = await (await fetch(`${MAIL}/api/v1/messages?limit=30`)).json();
    const m = list.messages.find(
      (x) => x.To.some((t) => t.Address.toLowerCase() === address) && new Date(x.Created) >= after,
    );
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
const jpeg = (background) =>
  sharp({ create: { width: 900, height: 600, channels: 3, background } })
    .jpeg()
    .toBuffer();

test.beforeAll(async ({ browser }) => {
  if (!PASSWORD || !PIN) throw new Error('SEED_USER_PASSWORD / SEED_USER_PIN must be set in backend/.env');
  patient = await db.patient.findFirstOrThrow({
    where: { user: { email: 'e2e.patient@test.mv' } },
    select: { id: true, fullName: true, userId: true },
  });
  derm = await db.doctor.findFirstOrThrow({
    where: { user: { email: 'e2e.derm@test.mv' } },
    select: { id: true, userId: true, hospitalId: true },
  });
  await db.patientAllergy.updateMany({
    where: { patientId: patient.id, active: true },
    data: { active: false, inactivatedBy: derm.userId, inactivatedAt: new Date(), inactivatedReason: 'e2e reset' },
  });
  await db.patient.update({
    where: { id: patient.id },
    data: { allergyStatus: 'NOT_YET_ASSESSED', allergyStatusRecordedAt: null, allergyStatusRecordedBy: null },
  });
  await db.terminologyConcept.upsert({
    where: { system_code_version: { system: CODE.system, code: CODE.code, version: CODE.version } },
    update: { active: true, display: CODE.display },
    create: CODE,
  });
  // Second-level jitter: a rerun soon after must not reuse the doctor's slot (unique doctor + start).
  const startsAt = new Date(
    Math.floor((Date.now() - 3_600_000 - Math.floor(Math.random() * 1500) * 1000) / 1000) * 1000,
  );
  appt = await db.appointment.create({
    data: {
      patientId: patient.id,
      doctorId: derm.id,
      hospitalId: derm.hospitalId,
      startsAt,
      endsAt: new Date(startsAt.getTime() + 1_800_000),
      status: 'confirmed',
      reason: 'E2E dermatology',
    },
  });
  const grant = await db.consentGrant.create({
    data: {
      patientId: patient.id,
      granteeUserId: derm.userId,
      categories: [
        'DEMOGRAPHICS',
        'ENCOUNTERS',
        'DIAGNOSES',
        'PRESCRIPTIONS',
        'DERMATOLOGY',
        'CLINICAL_PHOTOS',
        'DOCUMENTS',
      ],
      purpose: 'TREATMENT',
      sourceAppointmentId: appt.id,
      validUntil: new Date(Date.now() + 3_600_000),
      grantedBy: patient.userId,
    },
  });
  await db.consentEvent.create({
    data: {
      grantId: grant.id,
      patientId: patient.id,
      type: 'GRANTED',
      actorUserId: patient.userId,
      details: { source: 'e2e' },
    },
  });

  ctx = await browser.newContext();
  page = await ctx.newPage();
  await page.goto('/login/?as=staff');
  await page.getByRole('button', { name: 'Doctor & hospital staff' }).click();
  await page.fill('#mv-identifier', 'e2e.derm@test.mv');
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
  for (const g of await db.consentGrant.findMany({
    where: { patientId: patient.id, granteeUserId: derm.userId, revokedAt: null },
    select: { id: true },
  })) {
    await db.consentGrant.update({
      where: { id: g.id },
      data: { revokedAt: new Date(), revokedBy: patient.userId, revokeReason: 'e2e done' },
    });
    await db.consentEvent.create({
      data: {
        grantId: g.id,
        patientId: patient.id,
        type: 'REVOKED',
        actorUserId: patient.userId,
        details: { source: 'e2e' },
      },
    });
  }
  await ctx?.close();
  await db.$disconnect();
});

test('Gate 10d: intake on the body map, bedside signs, a lesion recorded with its label', async () => {
  test.setTimeout(240_000);
  expect((await db.encounter.findUniqueOrThrow({ where: { id: encounterId } })).workspace).toBe('DERMATOLOGY');
  await expect(page.getByRole('button', { name: '3. Examination & lesions' })).toBeVisible();
  await page.getByText('No known allergies', { exact: true }).click();
  await page.getByRole('button', { name: 'Record allergy review' }).click();
  await expect(page.getByText('Confirmed in this encounter at')).toBeVisible();
  await page.getByRole('button', { name: 'Confirm current medicines' }).click();
  await expect(page.getByText('Confirmed in this encounter', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Next: Intake' }).click();
  await page.getByLabel(/^Presenting complaint/).fill('Itchy scaly plaques on the forearms for two months');
  await page.getByLabel(/^Duration \(days\)/).fill('56');
  // The site is pinned on the map, never typed; the genital view is not offered until opened.
  await expect(page.getByRole('button', { name: /^Genital/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Open the genital view' })).toBeVisible();
  await page.getByLabel('Add a finding at').selectOption({ label: 'Forearm (left)' });
  await page.getByRole('button', { name: 'Add lesion area' }).click();
  await expect(page.getByRole('img', { name: 'Where it is (body map), Front view: 1 finding' })).toBeVisible();
  await group(/^Joint symptoms/)
    .getByText('No', { exact: true })
    .click();
  await axe(page, 'derm intake with body map');

  await page.getByRole('button', { name: 'Next: Examination & lesions' }).click();
  await page.getByRole('button', { name: 'Add bedside signs row' }).click();
  await group('Bedside signs — row 1').getByRole('combobox', { name: 'Sign', exact: true }).selectOption('AUSPITZ');
  await group('Bedside signs — row 1')
    .getByLabel(/^Result/)
    .selectOption('POSITIVE');
  await page.getByRole('button', { name: 'Add bedside signs row' }).click();
  await group('Bedside signs — row 2').getByRole('combobox', { name: 'Sign', exact: true }).selectOption('NIKOLSKY');
  await group('Bedside signs — row 2')
    .getByLabel(/^Result/)
    .selectOption('NOT_TESTED');

  const lesions = page.getByRole('region', { name: 'Lesions' });
  await lesions.getByLabel(/^Site \(front\)/).selectOption({ label: 'Forearm (left)' });
  await lesions.getByRole('button', { name: 'Use this site' }).click();
  await expect(lesions.getByText(/^New lesion at Forearm \(left\)/)).toBeVisible();
  await lesions.getByLabel(/^Primary morphology/).selectOption('PLAQUE');
  await lesions.getByRole('button', { name: 'Scale', exact: true }).click();
  await lesions.getByLabel('Length (mm)').fill('24');
  await lesions.getByLabel('Width (mm)').fill('18');
  await lesions.getByLabel('Colour').selectOption('ERYTHEMATOUS');
  await lesions.getByRole('button', { name: 'Save lesion' }).click();
  const saved = lesions.getByText(/^L\d+ recorded\.$/);
  await expect(saved).toBeVisible();
  lesionLabel = (await saved.textContent()).match(/L\d+/)[0];
  const row = await db.dermLesion.findFirstOrThrow({
    where: { patientId: patient.id, label: lesionLabel, hospitalId: derm.hospitalId },
  });
  lesionId = row.id;
  expect(row).toMatchObject({ region: 'forearm', side: 'LEFT', status: 'ACTIVE', firstEncounterId: encounterId });
  const entry = lesions.getByRole('listitem').filter({ hasText: `${lesionLabel} · Forearm (left) · active` });
  await expect(entry).toHaveCount(1);
  await expect(entry).toContainText(/\(this visit\): Plaque, with scale, 24 × 18 mm, erythematous/);
  await axe(page, 'derm examination and lesions');
});

test('Gate 10d: photographs against the lesion; genital needs explicit consent; two dated images compared', async () => {
  test.setTimeout(240_000);
  await page.getByRole('button', { name: 'Next: Photography' }).click();
  const photos = page.getByRole('region', { name: 'Photography' });
  await photos.getByLabel('Lesion', { exact: true }).selectOption({ label: `${lesionLabel} · Forearm (left)` });
  await photos
    .getByLabel(/^Photograph/)
    .setInputFiles({ name: 'lesion.jpg', mimeType: 'image/jpeg', buffer: await jpeg('#c08060') });
  await photos.getByRole('button', { name: 'Save photograph' }).click();
  await expect(photos.getByText(`Photograph saved for ${lesionLabel}.`)).toBeVisible();
  const img = await db.clinicalImage.findFirstOrThrow({ where: { lesionId }, orderBy: { createdAt: 'desc' } });
  expect(img).toMatchObject({
    encounterId,
    appointmentId: appt.id,
    region: 'forearm',
    laterality: 'LEFT',
    showToPatient: true,
  });

  // Genital region: the consent confirmation appears and is required.
  await photos.getByLabel('Lesion', { exact: true }).selectOption('');
  await photos.getByLabel(/^Region photographed/).selectOption('genital');
  await expect(photos.getByText(/explicit consent to photograph this region/)).toBeVisible();
  await photos
    .getByLabel(/^Photograph/)
    .setInputFiles({ name: 'g.jpg', mimeType: 'image/jpeg', buffer: await jpeg('#a0a0a0') });
  await photos.getByRole('button', { name: 'Save photograph' }).click();
  await expect(photos.getByRole('alert')).toContainText('Confirm the patient’s explicit consent');
  await photos.getByLabel(/^Region photographed/).selectOption('');

  // An earlier photograph of the same lesion (taken at a previous visit), through the API.
  const csrf = (await ctx.cookies()).find((c) => c.name === '__Host-mv_csrf')?.value;
  const early = await page.request.post(`/api/v1/clinical-images/appointments/${appt.id}`, {
    headers: { 'X-CSRF-Token': csrf },
    multipart: {
      file: { name: 'earlier.jpg', mimeType: 'image/jpeg', buffer: await jpeg('#d09070') },
      region: 'forearm',
      laterality: 'LEFT',
      imageType: 'CLOSE_UP',
      lesionId,
      capturedAt: new Date(Date.now() - 21 * 86_400_000).toISOString(),
    },
  });
  expect(early.status()).toBe(201);
  await page.reload();
  // Entries not yet on the server come back from this device's copy, as for any clinician.
  const keep = page.getByRole('button', { name: 'Keep restored draft' });
  if (
    await keep.waitFor({ state: 'visible', timeout: 8000 }).then(
      () => true,
      () => false,
    )
  )
    await keep.click();
  await page.getByRole('button', { name: '4. Photography' }).click();
  await expect(photos.getByRole('option', { name: `${lesionLabel} · Forearm (left) (2)` })).toBeAttached();
  await photos.getByLabel('Compare a lesion over time').selectOption(lesionId);
  const figures = photos.locator('figcaption');
  await expect(figures).toHaveCount(2);
  const [a, b] = await figures.allTextContents();
  expect(a.split(' · ')[0]).toBe(lesionLabel);
  expect(b.split(' · ')[0]).toBe(lesionLabel);
  expect(a.split(' · ')[1]).not.toBe(b.split(' · ')[1]);
  await expect(photos.getByRole('img', { name: `${lesionLabel} · ` })).toHaveCount(2);
  await photos.getByRole('button', { name: 'Use the slider' }).click();
  await expect(photos.getByRole('slider')).toBeVisible();
  await axe(page, 'derm photography and comparison');
});

test('Gate 10d: diagnosis opens PASI; Dermatology Rx with sites; isotretinoin blocked until its facts; sign', async () => {
  test.setTimeout(300_000);
  await page.getByRole('button', { name: '5. Diagnosis & procedure' }).click();
  await page.getByRole('button', { name: 'Add diagnosis' }).click();
  await page.getByRole('combobox').first().fill('L40');
  await page.getByRole('option', { name: /L40\.0/ }).click();

  await page.getByRole('button', { name: 'Next: Scores' }).click();
  const grid = [
    ['HEAD', 2, 1, 1, 20],
    ['UPPER_LIMBS', 2, 2, 1, 5],
    ['TRUNK', 3, 2, 2, 35],
    ['LOWER_LIMBS', 1, 1, 1, 0],
  ];
  for (const [i, [area, e, ind, d, pct]] of grid.entries()) {
    await page.getByRole('button', { name: 'Add pasi grading row' }).click();
    const r = group(`PASI grading — row ${i + 1}`);
    await r.getByLabel(/^Body area/).selectOption(area);
    await r.getByLabel(/^Erythema/).fill(String(e));
    await r.getByLabel(/^Induration/).fill(String(ind));
    await r.getByLabel(/^Desquamation/).fill(String(d));
    await r.getByLabel(/^Area involved/).fill(String(pct));
  }
  await expect(page.getByText(/^8\.1\b/)).toBeVisible();
  await expect(page.getByText('EASI', { exact: true })).toHaveCount(0);
  await axe(page, 'derm scores (PASI by context)');

  await page.getByRole('button', { name: 'Next: Dermatology Rx' }).click();
  const rx = page.getByRole('region', { name: `Dermatology prescription for ${patient.fullName}` });
  await group('Medicine 1: topical or systemic').getByText('Topical', { exact: true }).click();
  await rx.getByLabel('Medicine (generic name)').first().fill('Clobetasol propionate');
  await rx.getByLabel('Strength').first().fill('0.05%');
  await rx.getByLabel('Form').first().fill('ointment');
  await rx.getByLabel('Times a day').first().fill('2');
  await rx.getByLabel('Days', { exact: true }).first().fill('14');
  await rx.getByLabel('Region', { exact: true }).selectOption({ label: 'Forearm' });
  await rx.getByRole('combobox', { name: 'Side', exact: true }).selectOption('BILATERAL');
  await rx.getByRole('button', { name: 'Add site' }).click();
  await rx.getByLabel('Region', { exact: true }).selectOption({ label: 'Scalp' });
  await rx.getByRole('button', { name: 'Add site' }).click();
  await expect(rx.getByRole('list', { name: 'Application sites, medicine 1' })).toContainText('Forearm (both)');
  await rx.getByLabel(/^Taper/).fill('Once daily in the second week');
  await rx.getByRole('button', { name: 'Add medicine' }).click();
  await group('Medicine 2: topical or systemic').getByText('Systemic', { exact: true }).click();
  await rx.getByLabel('Medicine (generic name)').nth(1).fill('Isotretinoin');
  await rx.getByLabel('Strength').nth(1).fill('20 mg');
  await rx.getByLabel('Dose', { exact: true }).nth(1).fill('20');
  await rx.getByLabel('Times a day').nth(1).fill('1');
  await rx.getByLabel('Days', { exact: true }).nth(1).fill('30');
  await rx.getByRole('button', { name: 'Check safety' }).click();
  await expect(rx.getByRole('alert').filter({ hasText: 'Cannot issue' })).toContainText('Isotretinoin needs');
  await axe(page, 'derm Rx with isotretinoin blocked');

  // Record what isotretinoin needs, in this encounter.
  await page.getByLabel(/^Weight/).fill('60');
  await group(/^Of reproductive potential/)
    .getByText('Yes', { exact: true })
    .click();
  await group(/^Pregnancy status/)
    .getByText('Not pregnant', { exact: true })
    .click();
  await page.getByLabel(/^Baseline laboratory tests reviewed/).click();
  await page.getByLabel(/^Which tests and results/).fill('Fasting lipids and liver tests within range');
  await page.getByLabel(/^Sun protection/).fill('Broad-spectrum sunscreen every morning');
  await page.getByLabel(/^When to seek help/).fill('Return at once if the rash blisters or spreads fast');
  // Leaving and returning saves the working copy the check reads.
  await page.getByRole('button', { name: '6. Scores' }).click();
  await page.getByRole('button', { name: '7. Dermatology Rx' }).click();
  await expect(rx.getByLabel('Medicine (generic name)').nth(1)).toHaveValue('Isotretinoin');
  await rx.getByRole('button', { name: 'Check safety' }).click();
  await expect(rx.getByText('Interaction screening limited')).toBeVisible();
  await expect(rx.getByRole('alert').filter({ hasText: 'Cannot issue' })).toHaveCount(0);
  for (const box of await rx.getByRole('alert').getByRole('textbox').all())
    await box.fill('Reviewed with the patient; benefits outweigh the risk here');
  await rx.getByRole('button', { name: `Issue prescription for ${patient.fullName}` }).click();
  await stepUpIfAsked(page);
  await expect(rx.getByText(/^Issued RX-/)).toBeVisible();
  rxId = (await rx.getByText(/^Issued RX-/).textContent()).match(/RX-[0-9A-F]+/)[0];
  const issued = await db.prescription.findUniqueOrThrow({
    where: { id: rxId },
    include: { items: { orderBy: { position: 'asc' } } },
  });
  expect(issued.template).toBe('DERMATOLOGY');
  expect(issued.items[0]).toMatchObject({
    category: 'TOPICAL',
    applicationSites: [{ region: 'forearm', side: 'BILATERAL' }, { region: 'scalp' }],
  });
  expect(issued.templateData.advice).toMatchObject({ sunscreen: 'Broad-spectrum sunscreen every morning' });

  await page.getByRole('button', { name: 'Next: Follow-up' }).click();
  await page.getByLabel('Due date').fill(new Date(Date.now() + 28 * 86_400_000).toISOString().slice(0, 10));
  await page.getByLabel('Purpose').fill('Review response and reassess PASI');
  await page.getByRole('button', { name: 'Pasi', exact: true }).click();
  await axe(page, 'derm follow-up');

  await page.getByRole('button', { name: 'Next: Sign' }).click();
  await page.getByRole('button', { name: 'Sign encounter' }).click();
  await stepUpIfAsked(page);
  await expect(page.getByRole('heading', { name: 'Signed — version 1' })).toBeVisible();
  const signs = await db.encounterSection.findFirstOrThrow({ where: { encounterId, sectionKey: 'examination' } });
  expect(signs.content['derm.bedsideSigns']).toEqual([
    { sign: 'AUSPITZ', result: 'POSITIVE' },
    { sign: 'NIKOLSKY', result: 'NOT_TESTED' },
  ]);
  const pasi = await db.clinicalObservation.findFirstOrThrow({ where: { encounterId, code: 'derm.pasi' } });
  expect(Number(pasi.valueNumeric)).toBe(8.1);
  await expect
    .poll(async () => db.clinicalDocument.count({ where: { generatedKind: 'GENERAL_RX', sourceId: rxId } }), {
      timeout: 60_000,
    })
    .toBe(1);
});

test('Gate 10d: the patient sees where to apply each medicine, their photographs, and keeps the hives diary', async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const pctx = await browser.newContext();
  const p = await pctx.newPage();
  const t0 = new Date(Date.now() - 2000);
  await p.goto('/login/');
  await p.fill('#mv-identifier', 'e2e.patient@test.mv');
  await p.fill('#mv-secret', PIN);
  await p.getByRole('button', { name: 'Sign in' }).click();
  const newDevice = p.getByText('This device is new');
  await Promise.race([
    newDevice.waitFor({ timeout: 60_000 }),
    p.waitForURL('**/patient/dashboard/**', { timeout: 60_000 }),
  ]);
  if (await newDevice.isVisible()) {
    await p.locator('input[autocomplete="one-time-code"]').fill(await otpFor('e2e.patient@test.mv', t0));
    await p.getByRole('button', { name: 'Verify' }).click();
  }
  await p.waitForURL('**/patient/dashboard/**', { timeout: 60_000 });
  await p.goto('/patient/skin/');
  await expect(p.getByRole('heading', { name: 'My skin care' })).toBeVisible();
  await expect(p.getByText('Where to apply: Forearm (both), Scalp')).toBeVisible();
  await expect(p.getByRole('img', { name: 'Where to apply your skin medicines (front)' })).toBeVisible();
  await expect(p.getByText('Broad-spectrum sunscreen every morning')).toBeVisible();
  await expect(p.getByRole('img', { name: `Skin photograph, ${lesionLabel} · ` })).toHaveCount(2);
  await axe(p, 'patient skin page');
  await p
    .getByRole('group', { name: 'Hives in the last 24 hours' })
    .getByText('Fewer than 20', { exact: true })
    .click();
  await p.getByRole('group', { name: 'Itch in the last 24 hours' }).getByText('Mild', { exact: true }).click();
  await p.getByRole('button', { name: 'Save this day' }).click();
  await expect(p.getByRole('status')).toContainText('Saved');
  const logged = await db.clinicalObservation.findFirstOrThrow({
    where: { patientId: patient.id, code: 'derm.uasDay' },
    orderBy: { createdAt: 'desc' },
  });
  expect(logged).toMatchObject({ provenance: 'P4_PATIENT_REPORTED', valueText: '1,1' });
  await pctx.close();
});

test('Gate 10d: the new dermatology screens have 0 serious/critical axe violations', () => {
  expect(axeFindings).toEqual([]);
});
