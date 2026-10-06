// Phase 10c browser gate (brief §7.4 acceptance): a psychologist's encounter opens in the
// PSYCHOLOGY workspace (no prescribing) → intake → PHQ-9 entered by item number (live score;
// item 9 positive raises the red risk banner) and a licensed instrument offered only as an
// external result → test-session validity → risk assessment with a disposition → signing is
// refused until a safety plan is made or reviewed in the session → process notes saved
// (author-only) → therapy plan published → signed; the client sees the crisis line, goals, the
// safety plan and homework (check-in, patient-reported) — never the process notes.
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
const NOTE = 'E2E process note: rupture repaired after discussing lateness.';

let patient;
let psych;
let ctx;
let page;
let totpSecret;
let encounterId;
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
  psych = await db.doctor.findFirstOrThrow({ where: { user: { email: 'e2e.psych@test.mv' } }, select: { id: true, userId: true, hospitalId: true } });
  await db.patientAllergy.updateMany({
    where: { patientId: patient.id, active: true },
    data: { active: false, inactivatedBy: psych.userId, inactivatedAt: new Date(), inactivatedReason: 'e2e reset' },
  });
  await db.patient.update({ where: { id: patient.id }, data: { allergyStatus: 'NOT_YET_ASSESSED', allergyStatusRecordedAt: null, allergyStatusRecordedBy: null } });
  // Second-level jitter: a rerun soon after must not reuse the doctor's slot (unique doctor + start).
  const startsAt = new Date(Math.floor((Date.now() - 3_600_000 - Math.floor(Math.random() * 1500) * 1000) / 1000) * 1000);
  const appt = await db.appointment.create({
    data: { patientId: patient.id, doctorId: psych.id, hospitalId: psych.hospitalId, startsAt, endsAt: new Date(startsAt.getTime() + 3_000_000), status: 'confirmed', reason: 'E2E psychology' },
  });
  // The usual treatment grant, and the separate psychotherapy-notes grant the client gives on its own.
  for (const categories of [['DEMOGRAPHICS', 'ENCOUNTERS', 'DIAGNOSES', 'PSYCHOLOGY_SUMMARY', 'DOCUMENTS'], ['PSYCHOTHERAPY_NOTES']]) {
    const grant = await db.consentGrant.create({
      data: { patientId: patient.id, granteeUserId: psych.userId, categories, purpose: 'TREATMENT', sourceAppointmentId: appt.id, validUntil: new Date(Date.now() + 3_600_000), grantedBy: patient.userId },
    });
    await db.consentEvent.create({ data: { grantId: grant.id, patientId: patient.id, type: 'GRANTED', actorUserId: patient.userId, details: { source: 'e2e' } } });
  }

  ctx = await browser.newContext();
  page = await ctx.newPage();
  await page.goto('/login/?as=staff');
  await page.getByRole('button', { name: 'Doctor & hospital staff' }).click();
  await page.fill('#mv-identifier', 'e2e.psych@test.mv');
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
  for (const g of await db.consentGrant.findMany({ where: { patientId: patient.id, granteeUserId: psych.userId, revokedAt: null }, select: { id: true } })) {
    await db.consentGrant.update({ where: { id: g.id }, data: { revokedAt: new Date(), revokedBy: patient.userId, revokeReason: 'e2e done' } });
    await db.consentEvent.create({ data: { grantId: g.id, patientId: patient.id, type: 'REVOKED', actorUserId: patient.userId, details: { source: 'e2e' } } });
  }
  await ctx?.close();
  await db.$disconnect();
});

test('Gate 10c: intake and measures — PHQ-9 item 9 raises the risk banner; licensed tests are external-only', async () => {
  test.setTimeout(240_000);
  expect((await db.encounter.findUniqueOrThrow({ where: { id: encounterId } })).workspace).toBe('PSYCHOLOGY');
  await expect(page.getByRole('button', { name: '4. Risk & safety plan' })).toBeVisible();
  await expect(page.getByRole('button', { name: /Prescri/ })).toHaveCount(0);
  await page.getByText('No known allergies', { exact: true }).click();
  await page.getByRole('button', { name: 'Record allergy review' }).click();
  await expect(page.getByText('Confirmed in this encounter at')).toBeVisible();
  await page.getByRole('button', { name: 'Confirm current medicines' }).click();
  await expect(page.getByText('Confirmed in this encounter', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Next: Intake' }).click();
  await page.getByLabel(/^Presenting problem \(summary\)/).fill('Low mood and withdrawal for three months');
  await page.getByLabel(/^Referral question/).fill('Assessment of mood and treatment recommendation');
  await page.getByLabel(/^How often it happens/).fill('Most days');
  await page.getByLabel(/^How intense it is/).fill('Moderate');
  await page.getByLabel(/^How long it has gone on/).fill('Three months');
  await page.getByLabel(/^Impact on daily functioning/).fill('Missing work twice a week');
  await page.getByRole('button', { name: 'Add client goals row' }).click();
  await group(/Client goals — row 1/).getByLabel(/^Goal/).fill('Return to full-time work');
  await page.getByLabel(/^Consent for assessment given/).click();
  await expect(page.getByText('Trauma and adversity (sensitive — open only when needed)')).toBeVisible();
  await axe(page, 'psych intake');

  await page.getByRole('button', { name: 'Next: Assessment & measures' }).click();
  await page.getByLabel('Administer or record an instrument').selectOption('bdi2');
  await expect(page.getByText(/Licence required \(licensed\)\. Record the numbers from the external report only/)).toBeVisible();
  await page.getByLabel('Administer or record an instrument').selectOption('phq9');
  await expect(page.getByText(/Administer from the official form/)).toBeVisible();
  for (const [i, v] of [3, 3, 2, 2, 2, 1, 1, 1, 1].entries())
    await page.getByLabel(i === 8 ? 'Item 9 (risk item)' : `Item ${i + 1}`, { exact: true }).fill(String(v));
  await expect(page.getByText('Score 16 · Moderately severe · RISK ITEM POSITIVE')).toBeVisible();
  await page.getByRole('button', { name: 'Save PHQ-9' }).click();
  await expect(page.getByText('PHQ-9 saved — risk item positive')).toBeVisible();
  await expect(page.getByRole('alert').filter({ hasText: 'Risk identified in this session' })).toContainText('PHQ-9 item 9 answered above 0');
  for (const facet of ['effort', 'cooperation', 'freedom from fatigue', 'attention', 'rapport']) await choose(`Test-session validity — ${facet}`, 'Good');
  await page.getByLabel(/^Test-session validity — response style/).fill('Consistent responding');
  await axe(page, 'psych measures with risk banner');
});

test('Gate 10c: risk assessment — signing waits for a safety plan; process notes; therapy plan; sign', async () => {
  test.setTimeout(300_000);
  await page.getByRole('button', { name: 'Next: Risk & safety plan' }).click();
  await choose('Risk screen', 'No current concern');
  await page.getByLabel(/^Risk review/).fill('Passive death wish; no plan or intent');
  await page.getByLabel(/^Ideation \(nature, frequency\)/).fill('Occasional passive thoughts');
  await page.getByLabel(/^Plan and intent/).fill('None');
  await page.getByLabel(/^Access to means/).fill('None identified');
  await page.getByLabel(/^Previous attempts/).fill('None');
  await page.getByLabel(/^Protective factors/).fill('Daughter; faith');
  await choose('Disposition', 'Increased frequency');

  await page.getByRole('button', { name: '6. Session' }).click();
  await page.getByLabel(/^Modality/).selectOption('CBT');
  await choose('Delivery', 'In person');
  await page.getByLabel(/^Duration/).fill('50');
  await page.getByLabel(/^Interventions used/).fill('Psychoeducation; activity monitoring');
  await page.getByLabel(/^Homework set/).fill('Plan two pleasant activities this week');
  // Process notes: author-only, encrypted.
  await page.getByLabel('Process notes', { exact: true }).fill(NOTE);
  await page.getByRole('button', { name: 'Save process notes' }).click();
  await expect(page.getByText('Process notes saved (encrypted)')).toBeVisible();
  await axe(page, 'psych session with process notes');

  // Signing is refused while the risk session has no safety plan made or reviewed in it.
  await page.getByRole('button', { name: '8. Sign' }).click();
  await page.getByRole('button', { name: 'Sign encounter' }).click();
  await stepUpIfAsked(page);
  await expect(page.getByText(/Create or review the safety plan in this session before signing/)).toBeVisible();

  await page.getByRole('button', { name: '4. Risk & safety plan' }).click();
  const unchanged = page.getByRole('button', { name: 'Reviewed with the client — unchanged' });
  if (await unchanged.isVisible({ timeout: 3000 }).catch(() => false)) {
    // A safety plan from an earlier run: reviewed with the client in this session.
    await unchanged.click();
    await expect(page.getByText('Recorded: safety plan reviewed in this session')).toBeVisible();
  } else {
    // A draft left by an earlier, interrupted run is emptied first.
    const remove = page.getByRole('button', { name: /^Remove (warning signs|things i can do on my own to cope|people i can ask for help) \d+$/ });
    while (await remove.count()) await remove.first().click();
    await page.getByRole('button', { name: 'Add to “Warning signs”' }).click();
    await page.getByLabel(/^Warning signs \d+$/).last().fill('Not getting out of bed');
    await page.getByRole('button', { name: 'Add to “Things I can do on my own to cope”' }).click();
    await page.getByLabel(/^Things I can do on my own to cope \d+$/).last().fill('Walk to the temple');
    await page.getByRole('button', { name: 'Add to “People I can ask for help”' }).click();
    await page.getByLabel(/^People I can ask for help \d+: name$/).last().fill('Brother');
    await page.getByLabel(/^People I can ask for help \d+: phone$/).last().fill('+91 98765 43210');
    await page.getByRole('button', { name: 'Save safety plan draft' }).click();
    await expect(page.getByText('Draft saved')).toBeVisible();
    const why = page.getByLabel('Why the safety plan changed');
    if (await why.count()) await why.fill('Reviewed and updated with the client');
    await page.getByRole('button', { name: 'Publish safety plan' }).click();
    await expect(page.getByText('Safety plan published — the client can see it')).toBeVisible();
  }
  await axe(page, 'psych safety plan');

  await page.getByRole('button', { name: '7. Therapy plan' }).click();
  const plan = page.getByRole('region', { name: `Therapy plan for ${patient.fullName}` });
  await plan.getByLabel(/^Session frequency/).fill('Weekly');
  const problem = plan.getByLabel('Problem 1', { exact: true });
  if ((await problem.inputValue()) === '') await problem.fill('Low mood with withdrawal');
  const goal = plan.getByLabel('Goal 1', { exact: true });
  if ((await goal.inputValue()) === '') await goal.fill('Return to full-time work');
  await plan.getByLabel(/^Interventions/).fill(`Behavioural activation; cognitive restructuring (${Date.now()})`);
  await plan.getByRole('button', { name: 'Save therapy plan draft' }).click();
  await expect(plan.getByText('Draft saved')).toBeVisible();
  const why = plan.getByLabel('Why the plan changed');
  if (await why.count()) await why.fill('Updated after this assessment');
  await plan.getByRole('button', { name: `Publish therapy plan for ${patient.fullName}` }).click();
  await stepUpIfAsked(page);
  await expect(plan.getByText(/^Version \d+ published/)).toBeVisible();
  await axe(page, 'psych therapy plan');

  await page.getByRole('button', { name: 'Next: Sign' }).click();
  await page.getByRole('button', { name: 'Sign encounter' }).click();
  await stepUpIfAsked(page);
  await expect(page.getByRole('heading', { name: 'Signed — version 1' })).toBeVisible();
  const note = await db.psychProcessNote.findFirstOrThrow({ where: { encounterId } });
  expect(note.lockedAt).not.toBeNull();
  expect(Buffer.from(note.ciphertext).toString('latin1')).not.toContain('rupture');
});

test('Gate 10c: the client sees the crisis line, goals, safety plan and homework — never the process notes', async ({ browser }) => {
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
  await p.goto('/patient/therapy/');
  await expect(p.getByRole('link', { name: 'Call Tele-MANAS on 14416 — free, 24 hours' })).toBeVisible();
  await expect(p.getByText('Return to full-time work')).toBeVisible();
  await expect(p.getByRole('region', { name: /My safety plan/ })).toContainText('Not getting out of bed');
  await expect(p.getByText('Plan two pleasant activities this week')).toBeVisible();
  await axe(p, 'patient therapy page');
  await p.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(p.getByText('Thank you — your therapist will see this.')).toBeVisible();
  expect(await p.content()).not.toContain('rupture');
  const logged = await db.clinicalObservation.findFirstOrThrow({ where: { patientId: patient.id, code: 'psych.homework' }, orderBy: { createdAt: 'desc' } });
  expect(logged.provenance).toBe('P4_PATIENT_REPORTED');
  await pctx.close();
});

test('Gate 10c: the new psychology screens have 0 serious/critical axe violations', () => {
  expect(axeFindings).toEqual([]);
});
