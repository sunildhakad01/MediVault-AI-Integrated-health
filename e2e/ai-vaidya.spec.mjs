// Phase 11.1: AI-Vaidya from the browser goes through the API only. The patient asks on the
// assistant page → the request is POST /api/v1/ai/query (session cookie + CSRF) → the API
// asks the AI service with its signed token → an answer (or an honest "unavailable") is shown
// and an ai_audit row is written. The browser never talks to the service and never receives
// the service's internal fields. The old Next.js route is gone.
// Needs: dev stack up and `node backend/scripts/e2e-seed.js`. With the service on the local stub
// (compose.e2e-ai.yml) set E2E_AI_ANSWERS=1: the question must then be answered.
// The question is general (no patient records), so no patient data leaves the stack.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const require = createRequire(import.meta.url);
require('dotenv').config({ path: fileURLToPath(new URL('../backend/.env', import.meta.url)), quiet: true });
const backendRequire = createRequire(new URL('../backend/package.json', import.meta.url));
const { PrismaClient } = backendRequire('@prisma/client');

const PIN = process.env.SEED_USER_PIN;
const MAIL = process.env.E2E_MAILPIT || 'http://127.0.0.1:8025';
const db = new PrismaClient({ datasources: { db: { url: process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL } } });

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

test.afterAll(async () => {
  await db.$disconnect();
});

test('a patient asks AI-Vaidya: through the API, audited, no internal fields in the browser', async ({ page }) => {
  test.setTimeout(120_000);
  if (!PIN) throw new Error('SEED_USER_PIN must be set in backend/.env');
  const patient = await db.patient.findFirstOrThrow({ where: { user: { email: 'e2e.patient@test.mv' } }, select: { id: true } });
  const before = await db.aiAudit.count({ where: { patientId: patient.id } });

  await page.goto('/login/');
  const started = new Date(Date.now() - 2_000);
  await page.fill('#mv-identifier', 'e2e.patient@test.mv');
  await page.fill('#mv-secret', PIN);
  await page.getByRole('button', { name: 'Sign in' }).click();
  const otp = page.locator('input[autocomplete="one-time-code"]');
  if (await otp.waitFor({ timeout: 8_000 }).then(() => true, () => false)) {
    await otp.fill(await otpFor('e2e.patient@test.mv', started));
    await page.getByRole('button', { name: /Verify/ }).click();
  }
  await page.waitForURL('**/patient/dashboard/**');

  const hosts = new Set();
  page.on('request', (r) => hosts.add(new URL(r.url()).host));
  await page.goto('/ai-vaidya/');
  const input = page.getByPlaceholder(/Ask/).first();
  await expect(input).toBeVisible();
  const [response] = await Promise.all([
    page.waitForResponse((r) => r.url().includes('/api/v1/ai/query') && r.request().method() === 'POST', { timeout: 60_000 }),
    (async () => {
      await input.fill('What is dengue and how is it spread?');
      await page.keyboard.press('Enter');
    })(),
  ]);
  const body = await response.json();
  // 200 with an answer, or the API's honest 503/504 when the providers are down — never a 404.
  expect(process.env.E2E_AI_ANSWERS ? [200] : [200, 503, 504]).toContain(response.status());
  if (response.status() === 200) {
    expect(typeof body.data.response).toBe('string');
    expect(body.data).not.toHaveProperty('audit');
    expect(body.data).not.toHaveProperty('trace');
    expect(body.data).not.toHaveProperty('provider_errors');
  }
  // The question and then a reply (answer or the unavailable message) appear in the conversation.
  const log = page.getByRole('log', { name: 'Conversation with AI-Vaidya' });
  await expect(log).toContainText('What is dengue and how is it spread?');
  await expect.poll(async () => (await log.innerText()).length, { timeout: 30_000 }).toBeGreaterThan(80);
  // The browser only ever talks to the web origin (which proxies /api to the API).
  expect([...hosts].filter((h) => h.includes('8010') || h.includes('ai-vaidya'))).toEqual([]);
  await expect.poll(() => db.aiAudit.count({ where: { patientId: patient.id } })).toBe(before + 1);
  const row = await db.aiAudit.findFirstOrThrow({ where: { patientId: patient.id }, orderBy: { seq: 'desc' } });
  expect(row).toMatchObject({ portal: 'patient', actorRole: 'patient' });
  // The service reports the hash of the de-identified prompt; a request it never saw has none.
  if (response.status() === 200) expect(row.promptHash).toMatch(/^[0-9a-f]{64}$/);
  else expect(row.promptHash).toBeNull();

  // The retired Next.js route is gone: the path is proxied to the API, which has no such route
  // (the old handler answered 405 to a GET).
  const old = await page.request.get('/api/ai-vaidya/query/');
  expect(old.status()).toBe(404);

  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  const serious = r.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`);
  expect(serious).toEqual([]);
});
