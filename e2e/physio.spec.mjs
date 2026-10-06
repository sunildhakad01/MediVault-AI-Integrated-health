// Phase 10b browser gate (brief §7.5 acceptance): a physiotherapist's encounter opens in the
// PHYSIOTHERAPY workspace → assessment with SMART goals, a precautions checklist (sternal) and
// a positive red flag → body chart (knee, left) → ROM and MMT tables → the exercise plan is
// blocked by the red flag and by an exercise that conflicts with the precaution → decision and
// reason recorded → published (v n), progressed with a reason (v n+1, the earlier version
// intact and diffable) → signed; the next session shows the precaution banner and, once
// signed, ROM and strength trends; the patient ticks the home programme (P4) and the
// clinician sees it as patient-reported; the exercise plan PDF is rendered. axe on new screens.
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
let physio;
let ctx;
let page;
let totpSecret;
let planId;
let publishedNo;
let assessmentId;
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

async function appointmentAt(msAgo) {
  // Second-level jitter: a rerun soon after must not reuse the doctor's slot (unique doctor + start).
  const jitter = Math.floor(Math.random() * 1500) * 1000;
  const startsAt = new Date(Math.floor((Date.now() - msAgo - jitter) / 1000) * 1000);
  const appt = await db.appointment.create({
    data: {
      patientId: patient.id,
      doctorId: physio.id,
      hospitalId: physio.hospitalId,
      startsAt,
      endsAt: new Date(startsAt.getTime() + 1_800_000),
      status: 'confirmed',
      reason: 'E2E physiotherapy',
    },
  });
  const grant = await db.consentGrant.create({
    data: {
      patientId: patient.id,
      granteeUserId: physio.userId,
      categories: ['DEMOGRAPHICS', 'ENCOUNTERS', 'DIAGNOSES', 'PHYSIOTHERAPY', 'DOCUMENTS'],
      purpose: 'TREATMENT',
      sourceAppointmentId: appt.id,
      validUntil: new Date(Date.now() + 3_600_000),
      grantedBy: patient.userId,
    },
  });
  await db.consentEvent.create({ data: { grantId: grant.id, patientId: patient.id, type: 'GRANTED', actorUserId: patient.userId, details: { source: 'e2e' } } });
  return appt;
}

async function startEncounter(appt) {
  await page.goto(`/doctor/patients/${patient.id}/?appointmentId=${appt.id}`);
  await page.getByRole('button', { name: `Start encounter for ${patient.fullName}` }).click();
  await page.waitForURL('**/encounters/**');
  return page.url().match(/encounters\/([0-9a-f-]{36})/)[1];
}

const group = (name) => page.getByRole('group', { name });
// Region names match by substring: the heading carries the version number.
const builder = () => page.getByRole('region', { name: `Exercise plan for ${patient.fullName}` });

test.beforeAll(async ({ browser }) => {
  if (!PASSWORD || !PIN) throw new Error('SEED_USER_PASSWORD / SEED_USER_PIN must be set in backend/.env');
  patient = await db.patient.findFirstOrThrow({ where: { user: { email: 'e2e.patient@test.mv' } }, select: { id: true, fullName: true, userId: true } });
  physio = await db.doctor.findFirstOrThrow({ where: { user: { email: 'e2e.physio@test.mv' } }, select: { id: true, userId: true, hospitalId: true } });
  await db.patientAllergy.updateMany({
    where: { patientId: patient.id, active: true },
    data: { active: false, inactivatedBy: physio.userId, inactivatedAt: new Date(), inactivatedReason: 'e2e reset' },
  });
  await db.patient.update({ where: { id: patient.id }, data: { allergyStatus: 'NOT_YET_ASSESSED', allergyStatusRecordedAt: null, allergyStatusRecordedBy: null } });

  ctx = await browser.newContext();
  page = await ctx.newPage();
  await page.goto('/login/?as=staff');
  await page.getByRole('button', { name: 'Doctor & hospital staff' }).click();
  await page.fill('#mv-identifier', 'e2e.physio@test.mv');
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
  for (const g of await db.consentGrant.findMany({ where: { patientId: patient.id, granteeUserId: physio.userId, revokedAt: null }, select: { id: true } })) {
    await db.consentGrant.update({ where: { id: g.id }, data: { revokedAt: new Date(), revokedBy: patient.userId, revokeReason: 'e2e done' } });
    await db.consentEvent.create({ data: { grantId: g.id, patientId: patient.id, type: 'REVOKED', actorUserId: patient.userId, details: { source: 'e2e' } } });
  }
  await ctx?.close();
  await db.$disconnect();
});

test('Gate 10b: assessment — goals, precautions, red flag, body chart, ROM and MMT', async () => {
  test.setTimeout(240_000);
  const encounterId = await startEncounter(await appointmentAt(7_200_000));
  assessmentId = encounterId;
  expect((await db.encounter.findUniqueOrThrow({ where: { id: encounterId } })).workspace).toBe('PHYSIOTHERAPY');
  await expect(page.getByRole('button', { name: '3. Precautions & flags' })).toBeVisible();

  // Review: allergies and medicines.
  await page.getByText('No known allergies', { exact: true }).click();
  await page.getByRole('button', { name: 'Record allergy review' }).click();
  await expect(page.getByText('Confirmed in this encounter at')).toBeVisible();
  await page.getByRole('button', { name: 'Confirm current medicines' }).click();
  await expect(page.getByText('Confirmed in this encounter', { exact: true })).toBeVisible();

  // Intake and SMART goals.
  await page.getByRole('button', { name: 'Next: Intake & goals' }).click();
  await page.getByLabel(/^Presenting problem/).fill('Left knee pain after a fall; recent heart surgery');
  await page.getByLabel(/^Functional limitations/).fill('Cannot manage stairs; difficulty rising from the floor');
  await page.getByRole('button', { name: 'Add patient goals row' }).click();
  await group(/Patient goals \(SMART\) — row 1/).getByLabel(/^Goal/).fill('Climb one flight of stairs with a rail in 6 weeks');
  await axe(page, 'physio intake');

  // Precautions and red flags: sternal precautions; a suspected fracture.
  await page.getByRole('button', { name: 'Next: Precautions & flags' }).click();
  await page.getByRole('button', { name: 'Add precautions and contraindications row' }).click();
  const prec = group(/Precautions and contraindications — row 1/);
  await prec.getByLabel(/^Precaution/).selectOption('STERNAL');
  await prec.getByLabel(/^Details/).fill('CABG six weeks ago');
  await prec.getByLabel(/^Until/).fill('2027-01-31');
  for (const flag of ['Cauda equina syndrome suspected', 'Spinal cord compression suspected', 'Infection suspected', 'Malignancy suspected', 'Inflammatory condition suspected'])
    await group(flag).getByText('No', { exact: true }).click();
  await group(/^Fracture suspected/).getByText('Yes', { exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Red flag: Fracture suspected' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Precautions', exact: true })).toContainText('Sternal precautions');
  await axe(page, 'physio precautions and red flags');

  // Pain and body chart: an area of pain on the left knee, from the keyboard path.
  await page.getByRole('button', { name: 'Next: Pain & body chart' }).click();
  await page.getByLabel('Add a finding at').selectOption({ label: 'Knee (left)' });
  await page.getByRole('button', { name: 'Add pain area' }).click();
  await page.getByLabel('Intensity 0–10, finding 1').fill('7');
  await expect(page.getByRole('img', { name: 'Body chart, Front view: 1 finding' })).toBeVisible();
  await page.getByLabel(/^Pain now/).fill('6');
  await axe(page, 'physio body chart');

  // Examination: ROM and MMT tables.
  await page.getByRole('button', { name: 'Next: Examination' }).click();
  await page.getByRole('button', { name: 'Add range of motion row' }).click();
  const rom = group(/Range of motion \(goniometry\) — row 1/);
  await rom.getByLabel(/^Joint/).selectOption('knee');
  await rom.getByLabel(/^Movement/).selectOption('flexion');
  await rom.getByLabel(/^Side/).selectOption('LEFT');
  await rom.getByLabel(/^Active/).fill('80');
  await rom.getByLabel(/^Passive/).fill('90');
  await page.getByRole('button', { name: 'Add manual muscle testing row' }).click();
  const mmt = group(/Manual muscle testing \(0–5\) — row 1/);
  await mmt.getByLabel(/^Muscle group/).selectOption('knee_extensors');
  await mmt.getByLabel(/^Side/).selectOption('LEFT');
  await mmt.getByLabel(/^Grade/).selectOption('3+');
  await axe(page, 'physio examination');
});

test('Gate 10b: red flag and precaution conflict block the plan; publish v n, progress to v n+1 with a reason', async () => {
  test.setTimeout(300_000);
  await page.getByRole('button', { name: '8. Exercise plan' }).click();
  await expect(builder()).toBeVisible();
  const b = builder();
  // A plan (or draft) from an earlier run is emptied first, so every run builds the same plan.
  const remove = b.getByRole('button', { name: /^Remove (Wall push-up|Static quadriceps)$/ });
  while (await remove.count()) await remove.first().click();
  await b.getByLabel('Search exercises').fill('Wall push');
  await b.getByRole('button', { name: 'Add Wall push-up' }).click();
  await b.getByLabel('Search exercises').fill('Static quad');
  await b.getByRole('button', { name: 'Add Static quadriceps' }).click();
  if ((await b.getByLabel(/^Goal 1$/).count()) === 0) await b.getByRole('button', { name: 'Use the assessment goals' }).click();
  await b.getByRole('button', { name: 'Save draft' }).click();
  await expect(b.getByText(/Cannot publish — Red flag: Fracture suspected/)).toBeVisible();
  await expect(b.getByText(/Wall push-up loads the upper limbs \(sternal precautions\)/)).toBeVisible();
  await expect(b.getByRole('button', { name: `Publish exercise plan for ${patient.fullName}` })).toBeDisabled();
  await axe(page, 'exercise plan builder (blocked)');

  // Record the red-flag decision; keep the push-up with a reason.
  await page.getByRole('button', { name: '3. Precautions & flags' }).click();
  await group(/^Decision after a red flag/).getByText('Cleared after assessment', { exact: true }).click();
  await page.getByLabel(/^Referral made \/ rationale for continuing/).fill('X-ray reviewed by orthopaedics: no fracture');
  await page.getByRole('button', { name: '8. Exercise plan' }).click();
  await b.getByLabel('Reason to keep it despite the precaution').fill('Cardiac surgeon cleared light wall push-ups');
  await b.getByRole('button', { name: 'Save draft' }).click();
  await expect(b.getByText('Draft saved and checked')).toBeVisible();
  await expect(b.getByText(/Cannot publish/)).toHaveCount(0);
  await expect(b.getByText(/kept: Cardiac surgeon cleared light wall push-ups/)).toBeVisible();
  const why = b.getByLabel('Why the plan changed');
  if (await why.count()) await why.fill('Plan reviewed at this assessment');
  await b.getByRole('button', { name: `Publish exercise plan for ${patient.fullName}` }).click();
  await stepUpIfAsked(page);
  const published = b.getByText(/^Version (\d+) published/);
  await expect(published).toBeVisible();
  publishedNo = Number((await published.textContent()).match(/Version (\d+)/)[1]);

  // Progress the plan: a new version needs a reason; the earlier one stays.
  const quads = b.getByRole('group', { name: /Static quadriceps/ });
  await quads.getByLabel('Reps').fill('15');
  await b.getByRole('button', { name: 'Save draft' }).click();
  await b.getByLabel('Why the plan changed').fill('Progressed: more quadriceps repetitions');
  await b.getByRole('button', { name: `Publish exercise plan for ${patient.fullName}` }).click();
  await expect(b.getByText(`Version ${publishedNo + 1} published`, { exact: false })).toBeVisible();
  const plan = await db.physioRehabPlan.findFirstOrThrow({ where: { patientId: patient.id, hospitalId: physio.hospitalId } });
  planId = plan.id;
  const earlier = await db.physioRehabPlanVersion.findFirstOrThrow({ where: { planId, versionNo: publishedNo } });
  expect(earlier.status).toBe('SUPERSEDED');
  expect(earlier.content.exercises.find((x) => x.libraryKey === 'quad_set').reps).toBe(10);
  await b.getByRole('button', { name: `Changes in exercise plan version ${publishedNo + 1}` }).click();
  await expect(b.getByText('Static quadriceps: changed')).toBeVisible();
});

test('Gate 10b: sign the assessment; the next session carries the precaution and shows ROM/strength trends', async () => {
  test.setTimeout(300_000);
  // After an earlier run the patient has physiotherapy history: this visit is then a follow-up
  // and needs its session record too.
  if ((await db.encounter.findUniqueOrThrow({ where: { id: assessmentId } })).type !== 'NEW') {
    await page.getByRole('button', { name: '7. Session' }).click();
    await page.getByLabel(/^Treatment delivered/).fill('Assessment and education');
    await page.getByLabel(/^Response to treatment/).fill('Understood the plan');
  }
  await page.getByRole('button', { name: '9. Sign' }).click();
  await page.getByRole('button', { name: 'Sign encounter' }).click();
  await stepUpIfAsked(page);
  await expect(page.getByRole('heading', { name: 'Signed — version 1' })).toBeVisible();
  expect(await db.physioPrecaution.count({ where: { patientId: patient.id, type: 'STERNAL', endedAt: null } })).toBeGreaterThan(0);

  // The next session (follow-up): the banner comes from the record.
  await startEncounter(await appointmentAt(3_600_000));
  await expect(page.getByRole('region', { name: 'Precautions', exact: true })).toContainText('Sternal precautions');
  await page.getByRole('button', { name: 'Confirmed unchanged' }).click();
  await page.getByRole('button', { name: 'Confirm current medicines' }).click();
  await expect(page.getByText('Confirmed in this encounter', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '2. Intake & goals' }).click();
  await page.getByLabel(/^Presenting problem/).fill('Knee review');
  await page.getByRole('button', { name: '4. Pain & body chart' }).click();
  await page.getByLabel(/^Pain now/).fill('3');
  await page.getByRole('button', { name: '5. Examination' }).click();
  await page.getByRole('button', { name: 'Add range of motion row' }).click();
  const rom = group(/Range of motion \(goniometry\) — row 1/);
  await rom.getByLabel(/^Joint/).selectOption('knee');
  await rom.getByLabel(/^Movement/).selectOption('flexion');
  await rom.getByLabel(/^Side/).selectOption('LEFT');
  await rom.getByLabel(/^Active/).fill('105');
  await page.getByRole('button', { name: 'Add manual muscle testing row' }).click();
  const mmt = group(/Manual muscle testing \(0–5\) — row 1/);
  await mmt.getByLabel(/^Muscle group/).selectOption('knee_extensors');
  await mmt.getByLabel(/^Side/).selectOption('LEFT');
  await mmt.getByLabel(/^Grade/).selectOption('4-');
  await page.getByRole('button', { name: '7. Session' }).click();
  await page.getByLabel(/^Treatment delivered/).fill('Knee mobilisation and quadriceps strengthening');
  await page.getByLabel(/^Response to treatment/).fill('Less pain after the session');
  await axe(page, 'physio session');
  await page.getByRole('button', { name: '9. Sign' }).click();
  await page.getByRole('button', { name: 'Sign encounter' }).click();
  await stepUpIfAsked(page);
  await expect(page.getByRole('heading', { name: 'Signed — version 1' })).toBeVisible();

  await page.reload();
  const progress = page.getByRole('region', { name: 'Rehabilitation progress' });
  await expect(progress.getByText(/Knee flexion \(left\): from \d+° to 105°/)).toBeVisible();
  await expect(progress.getByRole('img', { name: /Knee flexion \(left\) trend from \d+ degrees to 105 degrees/ })).toBeVisible();
  await expect(progress.getByText(/Knee extensors \(left\): .*→ 4-$/)).toBeVisible();
  await expect(progress.getByText(/Pain \(NPRS\): from \d+\/10 to 3\/10/)).toBeVisible();
  await axe(page, 'physio progress');
  await expect
    .poll(async () => db.clinicalDocument.count({ where: { generatedKind: 'REHAB_PLAN', sourceId: planId, sourceVersion: { in: [publishedNo, publishedNo + 1] } } }), { timeout: 60_000 })
    .toBe(2);
});

test('Gate 10b: the patient ticks the home programme; the clinician sees it as patient-reported', async ({ browser }) => {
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
  await p.goto('/patient/exercise-plan/');
  await expect(p.getByText(`Version ${publishedNo + 1}`, { exact: false })).toBeVisible();
  await expect(p.getByRole('region', { name: 'Precautions from your physiotherapist' })).toContainText('Sternal precautions');
  await expect(p.getByText(/Static quadriceps/)).toBeVisible();
  await expect(p.getByText(/1 × 15, hold 5 s, twice a day, every day/)).toBeVisible();
  await axe(p, 'patient exercise plan');
  await p.getByRole('checkbox', { name: /Static quadriceps/ }).check();
  await p.getByRole('button', { name: "Save today's ticks" }).click();
  await expect(p.getByText('Saved — your physiotherapist will see it.')).toBeVisible();
  const logged = await db.clinicalObservation.findFirstOrThrow({
    where: { patientId: patient.id, provenance: 'P4_PATIENT_REPORTED', code: 'physio.hepAdherence' },
    orderBy: { createdAt: 'desc' },
  });
  expect(Number(logged.valueNumeric)).toBe(50);
  await pctx.close();

  // The clinician's progress card shows the patient's log, labelled patient-reported.
  await page.reload();
  await expect(
    page.getByRole('region', { name: 'Rehabilitation progress' }).getByText(/Home programme adherence \(patient log\): .*\(patient-reported\)/),
  ).toBeVisible();
});

test('Gate 10b: the new physiotherapy screens have 0 serious/critical axe violations', () => {
  expect(axeFindings).toEqual([]);
});
