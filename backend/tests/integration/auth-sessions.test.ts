// Phase 3 gate (brief §6): sessions on real PostgreSQL 17 + Valkey 8 with TWO
// API replicas (separate processes) behind one cookie jar, as a load balancer
// would present them.
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { GenericContainer, type StartedTestContainer } from 'testcontainers';
import { Redis } from 'ioredis';
import { startTestDb, type TestDb } from './helpers/db.ts';
import { hashSecret } from '../../src/platform/auth/credentials.ts';
import { createInvite } from '../../src/platform/auth/invites.ts';

const serverJs = fileURLToPath(new URL('../../server.js', import.meta.url));
// Throwaway credentials, fresh per run (nothing credential-like is committed).
const VALKEY_PASSWORD = randomBytes(18).toString('base64url');
const PIN = '739164';
const PASSWORD = `It-${randomBytes(12).toString('base64url')}`;
const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');

let db: TestDb;
let valkey: StartedTestContainer;
let mailpit: StartedTestContainer;
let MAIL = '';
let redis: Redis;
const replicas: ChildProcess[] = [];
let A = '';
let B = '';

async function startReplica(port: number, env: Record<string, string>): Promise<string> {
  const child = spawn(process.execPath, [serverJs], {
    cwd: tmpdir(), // no developer .env can leak in
    env: {
      PATH: process.env.PATH ?? '',
      PORT: String(port),
      NODE_ENV: 'test',
      FRONTEND_URL: 'http://localhost:3000',
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout?.on('data', (d) => (output += d));
  child.stderr?.on('data', (d) => (output += d));
  replicas.push(child);
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 120; i++) {
    try {
      if ((await fetch(`${url}/health/live`)).ok) return url;
    } catch {
      // not listening yet
    }
    if (child.exitCode !== null) throw new Error(`replica exited: ${output}`);
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`replica on ${port} did not start: ${output}`);
}

/** One browser: a cookie jar shared by whichever replica answers. */
class Browser {
  jar = new Map<string, string>();
  setCookies: string[] = [];
  async call(base: string, method: string, path: string, body?: unknown, opts: { csrf?: boolean } = {}) {
    const headers: Record<string, string> = {};
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (this.jar.size) headers.cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
    if (opts.csrf !== false && this.jar.has('__Host-mv_csrf'))
      headers['x-csrf-token'] = this.jar.get('__Host-mv_csrf') ?? '';
    const res = await fetch(base + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const c of res.headers.getSetCookie()) {
      this.setCookies.push(c);
      const pair = c.split(';')[0] ?? '';
      const i = pair.indexOf('=');
      const [k, v] = [pair.slice(0, i), pair.slice(i + 1)];
      if (!v || /Expires=Thu, 01 Jan 1970/.test(c)) this.jar.delete(k);
      else this.jar.set(k, v);
    }
    const json = (res.headers.get('content-type')?.includes('json') ? await res.json() : null) as {
      data?: Record<string, unknown>;
      error?: { code: string };
    } | null;
    return { status: res.status, data: json?.data ?? {}, code: json?.error?.code };
  }
}

/** The newest one-time code e-mailed to `address` (the suite's own Mailpit). */
async function mailedCode(address: string): Promise<string> {
  for (let i = 0; i < 40; i++) {
    const list = (await (await fetch(`${MAIL}/api/v1/messages?limit=20`)).json()) as {
      messages: { ID: string; To: { Address: string }[] }[];
    };
    const m = list.messages.find((x) => x.To.some((to) => to.Address.toLowerCase() === address));
    if (m) {
      const full = (await (await fetch(`${MAIL}/api/v1/message/${m.ID}`)).json()) as { HTML?: string };
      const code = (full.HTML ?? '').match(/>(\d{6})</)?.[1];
      if (code) return code;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`no code e-mailed to ${address}`);
}

/** A browser whose device this user has already confirmed. */
async function trustedBrowser(userId: string): Promise<Browser> {
  const device = randomBytes(32).toString('base64url');
  await db.su.userDevice.create({ data: { userId, deviceHash: sha256(device), verifiedAt: new Date() } });
  const browser = new Browser();
  browser.jar.set('__Host-mv_dev', device);
  return browser;
}

async function patientWithTrustedDevice(email: string, extra: Record<string, unknown> = {}) {
  const user = await db.su.user.create({
    data: {
      userId: `MV-IND-${randomBytes(3).toString('hex').toUpperCase()}`,
      email,
      role: 'patient',
      pinHash: await hashSecret(PIN),
      pinLength: '6',
      ...extra,
    },
  });
  const device = randomBytes(32).toString('base64url');
  await db.su.userDevice.create({ data: { userId: user.userId, deviceHash: sha256(device), verifiedAt: new Date() } });
  const browser = new Browser();
  browser.jar.set('__Host-mv_dev', device);
  return { user, browser };
}

beforeAll(async () => {
  db = await startTestDb();
  valkey = await new GenericContainer('valkey/valkey:8-bookworm')
    .withCommand(['valkey-server', '--requirepass', VALKEY_PASSWORD, '--save', ''])
    .withExposedPorts(6379)
    .start();
  const redisUrl = `redis://:${VALKEY_PASSWORD}@${valkey.getHost()}:${valkey.getMappedPort(6379)}`;
  redis = new Redis(redisUrl);
  // Staff confirm a new device with an e-mailed code: a throwaway mail sink for this suite.
  mailpit = await new GenericContainer('axllent/mailpit:v1.27').withExposedPorts(1025, 8025).start();
  MAIL = `http://${mailpit.getHost()}:${mailpit.getMappedPort(8025)}`;
  const env = {
    DATABASE_URL: db.urlFor('mv_app'),
    REDIS_URL: redisUrl,
    MV_KEK: randomBytes(32).toString('base64'),
    EMAIL_HOST: mailpit.getHost(),
    EMAIL_PORT: String(mailpit.getMappedPort(1025)),
  };
  [A, B] = await Promise.all([startReplica(39101, env), startReplica(39102, env)]);
});

afterAll(async () => {
  for (const r of replicas) r.kill();
  redis?.disconnect();
  await valkey?.stop();
  await mailpit?.stop();
  await db?.stop();
});

describe('sessions across replicas', () => {
  test('session cookie flags: HttpOnly; Secure; SameSite=Lax; Path=/; __Host- prefix', async () => {
    const { browser } = await patientWithTrustedDevice('flags@test.invalid');
    const r = await browser.call(A, 'POST', '/api/v1/auth/login', { identifier: 'flags@test.invalid', secret: PIN });
    expect(r.data.next).toBe('DONE');
    const sid = browser.setCookies.find((c) => c.startsWith('__Host-mv_sid=')) ?? '';
    expect(sid).toMatch(/; HttpOnly/i);
    expect(sid).toMatch(/; Secure/i);
    expect(sid).toMatch(/; SameSite=Lax/i);
    expect(sid).toMatch(/; Path=\//);
    expect(sid).not.toMatch(/Domain=/i);
    const csrf = browser.setCookies.find((c) => c.startsWith('__Host-mv_csrf=')) ?? '';
    expect(csrf).not.toBe('');
    expect(csrf).not.toMatch(/HttpOnly/i);
  });

  test('CSRF token is required on unsafe methods', async () => {
    const { browser } = await patientWithTrustedDevice('csrf@test.invalid');
    await browser.call(A, 'POST', '/api/v1/auth/login', { identifier: 'csrf@test.invalid', secret: PIN });
    expect((await browser.call(B, 'POST', '/api/v1/auth/sessions/revoke-others', {}, { csrf: false })).code).toBe(
      'CSRF_FAILED',
    );
    expect((await browser.call(B, 'POST', '/api/v1/auth/sessions/revoke-others', {})).status).toBe(200);
  });

  test('logout on replica A → the very next request on replica B fails', async () => {
    const { browser } = await patientWithTrustedDevice('revoke@test.invalid');
    await browser.call(A, 'POST', '/api/v1/auth/login', { identifier: 'revoke@test.invalid', secret: PIN });
    const cookies = new Map(browser.jar);
    // warm B's view (and the shared cache)
    expect((await browser.call(B, 'GET', '/api/v1/auth/me')).status).toBe(200);
    expect((await browser.call(B, 'GET', '/api/v1/auth/me')).status).toBe(200);
    expect((await browser.call(A, 'POST', '/api/v1/auth/logout', {})).status).toBe(200);
    const stolen = new Browser();
    stolen.jar = cookies; // the old cookie, replayed
    const r = await stolen.call(B, 'GET', '/api/v1/auth/me');
    expect(r.status).toBe(401);
  });

  test('admin "revoke all sessions" style revocation reaches every replica', async () => {
    const { user, browser } = await patientWithTrustedDevice('revokeall@test.invalid');
    await browser.call(A, 'POST', '/api/v1/auth/login', { identifier: 'revokeall@test.invalid', secret: PIN });
    const second = new Browser();
    second.jar.set('__Host-mv_dev', browser.jar.get('__Host-mv_dev') ?? '');
    await second.call(B, 'POST', '/api/v1/auth/login', { identifier: 'revokeall@test.invalid', secret: PIN });
    expect((await second.call(A, 'GET', '/api/v1/auth/me')).status).toBe(200);
    expect((await browser.call(B, 'POST', '/api/v1/auth/sessions/revoke-others', {})).data.revoked).toBe(1);
    expect((await second.call(A, 'GET', '/api/v1/auth/me')).status).toBe(401);
    expect((await browser.call(A, 'GET', '/api/v1/auth/me')).status).toBe(200);
    expect(await db.su.authSession.count({ where: { userId: user.userId, revokedAt: null } })).toBe(1);
  });

  test('draft key (8.6): stable for the session on every replica, sealed at rest, gone after logout', async () => {
    const { browser } = await patientWithTrustedDevice('draftkey@test.invalid');
    await browser.call(A, 'POST', '/api/v1/auth/login', { identifier: 'draftkey@test.invalid', secret: PIN });
    // Two tabs racing on first use agree on one key.
    const [k1, k2] = await Promise.all([
      browser.call(A, 'GET', '/api/v1/auth/draft-key'),
      browser.call(B, 'GET', '/api/v1/auth/draft-key'),
    ]);
    expect(k1.status).toBe(200);
    expect(Buffer.from(String(k1.data.key), 'base64')).toHaveLength(32);
    expect(k2.data.key).toBe(k1.data.key);
    expect((await browser.call(B, 'GET', '/api/v1/auth/draft-key')).data.key).toBe(k1.data.key); // after a reload

    const row = await db.su.authSession.findUniqueOrThrow({ where: { id: String(k1.data.sessionId) } });
    expect(Buffer.from(row.draftKeySealed as Uint8Array).includes(Buffer.from(String(k1.data.key), 'base64'))).toBe(
      false,
    );

    const other = await patientWithTrustedDevice('draftkey2@test.invalid');
    await other.browser.call(A, 'POST', '/api/v1/auth/login', { identifier: 'draftkey2@test.invalid', secret: PIN });
    expect((await other.browser.call(A, 'GET', '/api/v1/auth/draft-key')).data.key).not.toBe(k1.data.key);

    const cookies = new Map(browser.jar);
    await browser.call(A, 'POST', '/api/v1/auth/logout', {});
    const replay = new Browser();
    replay.jar = cookies;
    expect((await replay.call(B, 'GET', '/api/v1/auth/draft-key')).status).toBe(401);
  });
});

describe('Valkey outage: Postgres fallback, never fail-open', () => {
  const pause = () => execFileSync('docker', ['pause', valkey.getId()]);
  const unpause = () => execFileSync('docker', ['unpause', valkey.getId()]);

  test('sign-in, use and revocation all work with Valkey stalled', async () => {
    const { browser } = await patientWithTrustedDevice('outage@test.invalid');
    pause();
    try {
      const login = await browser.call(A, 'POST', '/api/v1/auth/login', {
        identifier: 'outage@test.invalid',
        secret: PIN,
      });
      expect(login.data.next).toBe('DONE');
      expect((await browser.call(B, 'GET', '/api/v1/auth/me')).status).toBe(200);
      const cookies = new Map(browser.jar);
      await browser.call(A, 'POST', '/api/v1/auth/logout', {});
      const replay = new Browser();
      replay.jar = cookies;
      expect((await replay.call(B, 'GET', '/api/v1/auth/me')).status).toBe(401);
    } finally {
      unpause();
    }
  });

  test('an entry cached before a stall is never served after a logout during it', async () => {
    const { browser } = await patientWithTrustedDevice('stale@test.invalid');
    await browser.call(A, 'POST', '/api/v1/auth/login', { identifier: 'stale@test.invalid', secret: PIN });
    expect((await browser.call(A, 'GET', '/api/v1/auth/me')).status).toBe(200);
    expect((await browser.call(B, 'GET', '/api/v1/auth/me')).status).toBe(200);
    const tokenHash = sha256(browser.jar.get('__Host-mv_sid') ?? '');
    expect(await redis.exists(`sess:${tokenHash}`)).toBe(1); // cached
    const cookies = new Map(browser.jar);
    pause();
    try {
      await browser.call(A, 'POST', '/api/v1/auth/logout', {}); // DB revoked; cache delete cannot land
    } finally {
      unpause();
    }
    const replay = new Browser();
    replay.jar = cookies;
    for (const base of [B, A, B]) expect((await replay.call(base, 'GET', '/api/v1/auth/me')).status).toBe(401);
    // the replica that failed to delete flushes the keyspace once Valkey answers
    let left = 1;
    for (let i = 0; i < 20 && left; i++) {
      left = await redis.exists(`sess:${tokenHash}`);
      if (left) await new Promise((r) => setTimeout(r, 250));
    }
    expect(left).toBe(0);
  });
});

describe('factors and policy', () => {
  test('a 4-digit PIN holder must reset (no session is created)', async () => {
    const { browser } = await patientWithTrustedDevice('fourdigit@test.invalid');
    await db.su.user.update({
      where: { email: 'fourdigit@test.invalid' },
      data: { pinHash: await hashSecret('4821'), pinLength: '4' },
    });
    const r = await browser.call(A, 'POST', '/api/v1/auth/login', {
      identifier: 'fourdigit@test.invalid',
      secret: '4821',
    });
    expect(r.data.next).toBe('PIN_RESET_REQUIRED');
    expect(browser.jar.has('__Host-mv_sid')).toBe(false);
  });

  test('repeated failures lock the account (generic 429, same as unknown identifiers)', async () => {
    await patientWithTrustedDevice('lockout@test.invalid');
    const b = new Browser();
    const codes = [];
    for (let i = 0; i < 6; i++)
      codes.push(
        (await b.call(A, 'POST', '/api/v1/auth/login', { identifier: 'lockout@test.invalid', secret: '000001' }))
          .status,
      );
    expect(codes.slice(0, 5)).toEqual([401, 401, 401, 401, 401]);
    expect(codes[5]).toBe(429);
    // correct PIN is refused while locked
    expect(
      (await b.call(B, 'POST', '/api/v1/auth/login', { identifier: 'lockout@test.invalid', secret: PIN })).status,
    ).toBe(429);
    const unknown = [];
    for (let i = 0; i < 6; i++)
      unknown.push(
        (await b.call(A, 'POST', '/api/v1/auth/login', { identifier: 'ghost@test.invalid', secret: '000001' })).status,
      );
    expect(unknown).toEqual(codes);
  });

  test('a new device needs the code e-mailed to the account; step-up asks for the password again', async () => {
    const admin = await db.su.user.create({
      data: {
        userId: 'MV-IND-ADM001',
        email: 'root@test.invalid',
        role: 'super_admin',
        passwordHash: await hashSecret(PASSWORD),
      },
    });
    const b = new Browser();
    let r = await b.call(A, 'POST', '/api/v1/auth/login', { identifier: 'root@test.invalid', secret: PASSWORD });
    expect(r.data.next).toBe('OTP_REQUIRED');
    expect(r.data.sentTo).not.toContain('root@'); // masked
    const otpHandle = String(r.data.otpHandle);
    expect((await b.call(B, 'GET', '/api/v1/platform/stats')).status).toBe(401); // not signed in until the code
    expect((await b.call(B, 'POST', '/api/v1/auth/login/otp', { otpHandle, code: '000000' })).code).toBe(
      'INVALID_CODE',
    );
    r = await b.call(B, 'POST', '/api/v1/auth/login/otp', { otpHandle, code: await mailedCode('root@test.invalid') });
    expect(r.data.next).toBe('DONE');
    expect((await b.call(A, 'GET', '/api/v1/platform/stats')).status).toBe(200);

    // That device is trusted now: the next sign-in from it needs no code.
    const sameDevice = new Browser();
    sameDevice.jar.set('__Host-mv_dev', b.jar.get('__Host-mv_dev') ?? '');
    expect(
      (await sameDevice.call(A, 'POST', '/api/v1/auth/login', { identifier: 'root@test.invalid', secret: PASSWORD }))
        .data.next,
    ).toBe('DONE');

    // privileged action with a stale step-up → 403; a wrong password is refused; the password → allowed
    await db.su.authSession.updateMany({
      where: { userId: admin.userId, revokedAt: null },
      data: { stepUpAt: new Date(Date.now() - 10 * 60_000) },
    });
    await redis.flushall();
    const invite = { email: 'newadmin@test.invalid', role: 'platform_admin' };
    expect((await b.call(A, 'POST', '/api/v1/invites', invite)).code).toBe('STEP_UP_REQUIRED');
    expect((await b.call(A, 'POST', '/api/v1/auth/step-up', { secret: `${PASSWORD}x` })).code).toBe(
      'INVALID_CREDENTIALS',
    );
    expect((await b.call(A, 'POST', '/api/v1/auth/step-up', { secret: PASSWORD })).status).toBe(200);
    expect((await b.call(B, 'POST', '/api/v1/invites', invite)).status).toBe(201);

    // The authenticator routes are gone (DECISIONS 2026-11-25).
    expect((await b.call(A, 'POST', '/api/v1/auth/mfa/totp/enroll', {})).status).toBe(404);
    expect((await b.call(A, 'POST', '/api/v1/auth/login/mfa', { code: '123456' })).status).toBe(404);
  });

  test('issuing a prescription requires a fresh step-up (signing-class action)', async () => {
    const nurse = await db.su.user.create({
      data: {
        userId: 'MV-IND-NRS001',
        email: 'nurse.stepup@test.invalid',
        role: 'nurse',
        passwordHash: await hashSecret(PASSWORD),
      },
    });
    const b = await trustedBrowser(nurse.userId);
    expect(
      (await b.call(A, 'POST', '/api/v1/auth/login', { identifier: 'nurse.stepup@test.invalid', secret: PASSWORD }))
        .data.next,
    ).toBe('DONE');
    // Fresh sign-in counts as a step-up: the request reaches the handler (which then refuses on its own rules).
    expect((await b.call(B, 'POST', '/api/v1/prescriptions', { patientId: 'none', medicines: [] })).code).not.toBe(
      'STEP_UP_REQUIRED',
    );
    await db.su.authSession.updateMany({
      where: { userId: nurse.userId },
      data: { stepUpAt: new Date(Date.now() - 6 * 60_000) },
    });
    await redis.flushall();
    const stale = await b.call(B, 'POST', '/api/v1/prescriptions', { patientId: 'none', medicines: [] });
    expect(stale.status).toBe(403);
    expect(stale.code).toBe('STEP_UP_REQUIRED');
  });

  test('invites are single-use, provision the invited role, and verify the device that opened them', async () => {
    const inviter = await db.su.user.create({
      data: {
        userId: 'MV-IND-ADM002',
        email: 'hadmin@test.invalid',
        role: 'hospital_admin',
        passwordHash: await hashSecret(PASSWORD),
      },
    });
    const hospital = await db.su.hospital.create({
      data: {
        name: 'Synthetic Invite Hospital',
        email: 'inv@test.invalid',
        registrationNumber: 'TEST-INV',
        status: 'approved',
      },
    });
    const { token } = await db.su.$transaction((tx) =>
      createInvite(tx, {
        email: 'dr.new@test.invalid',
        role: 'doctor',
        hospitalId: hospital.id,
        invitedBy: inviter.userId,
      }),
    );
    const b = new Browser();
    expect((await b.call(A, 'POST', '/api/v1/invites/accept', { token, password: 'password123' })).code).toBe(
      'WEAK_PASSWORD',
    ); // breached list
    const r = await b.call(A, 'POST', '/api/v1/invites/accept', { token, password: PASSWORD, firstName: 'Synthetic' });
    expect(r.status).toBe(201);
    expect(r.data.next).toBe('DONE'); // the e-mailed link proved the mailbox
    expect((await b.call(B, 'GET', '/api/v1/auth/me')).data.session).toMatchObject({ stage: 'ACTIVE' });
    const created = await db.su.user.findUniqueOrThrow({
      where: { email: 'dr.new@test.invalid' },
      include: { hospitalMemberships: true },
    });
    expect(created.role).toBe('doctor');
    expect(created.hospitalMemberships.map((m) => m.hospitalId)).toEqual([hospital.id]);
    expect((await new Browser().call(B, 'POST', '/api/v1/invites/accept', { token, password: PASSWORD })).code).toBe(
      'INVITE_INVALID',
    );
  });
});
