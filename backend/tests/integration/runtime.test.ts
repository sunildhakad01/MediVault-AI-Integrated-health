// Phase 7 / Gate 7 on two real API replicas (server.js child processes) sharing one Valkey
// and one PostgreSQL:
//   /health/live and /health/ready (degraded, not unready, when ClamAV is missing);
//   teleconsult signaling with the doctor on replica A and the patient on replica B;
//   the rate limit is counted across replicas; TURN credentials are short-lived HMACs.
// SIGTERM draining is exercised on Linux containers (scripts/gate7): Windows has no SIGTERM.
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { GenericContainer, type StartedTestContainer } from 'testcontainers';
import { io as connect, type Socket } from 'socket.io-client';
import { startTestDb, type TestDb } from './helpers/db.ts';
import { buildTenant, type Session, type Tenant } from './helpers/world.ts';

const serverJs = fileURLToPath(new URL('../../server.js', import.meta.url));
const VALKEY_PASSWORD = 'runtime-test-only-0123456789';
const TURN_SECRET = randomBytes(32).toString('hex');

let db: TestDb;
let valkey: StartedTestContainer;
let T: Tenant;
const replicas: ChildProcess[] = [];
const sockets: Socket[] = [];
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

const socketFor = (url: string, who: Session) => {
  const s = connect(url, { path: '/telemed', transports: ['websocket'], extraHeaders: { cookie: who.cookie } });
  sockets.push(s);
  return s;
};
const once = <T>(s: Socket, event: string, ms = 10_000) =>
  new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`no ${event} within ${ms} ms`)), ms);
    s.once(event, (payload: T) => {
      clearTimeout(t);
      resolve(payload);
    });
  });
const join = (s: Socket, appointmentId: string) =>
  new Promise<Record<string, unknown>>((resolve) => s.emit('join', { appointmentId }, resolve));

beforeAll(async () => {
  db = await startTestDb();
  valkey = await new GenericContainer('valkey/valkey:8-bookworm')
    .withCommand(['valkey-server', '--requirepass', VALKEY_PASSWORD, '--save', ''])
    .withExposedPorts(6379)
    .start();
  T = await buildTenant(db.su, 'A');
  const env = {
    DATABASE_URL: db.urlFor('mv_app'),
    REDIS_URL: `redis://:${VALKEY_PASSWORD}@${valkey.getHost()}:${valkey.getMappedPort(6379)}`,
    MV_KEK: randomBytes(32).toString('base64'),
    CLAMAV_HOST: '127.0.0.1',
    CLAMAV_PORT: '1', // nothing listens: ClamAV is "down"
    TURN_URLS: 'stun:turn.test.invalid:3478,turn:turn.test.invalid:3478',
    TURN_SECRET,
    SHUTDOWN_DRAIN_MS: '0',
  };
  [A, B] = await Promise.all([startReplica(39201, env), startReplica(39202, env)]);
}, 300_000);

afterAll(async () => {
  sockets.forEach((s) => s.disconnect());
  for (const r of replicas) r.kill();
  await valkey?.stop();
  await db?.stop();
});

describe('health', () => {
  test('live answers; ready is 200 with ClamAV down (reported as degraded), on both replicas', async () => {
    for (const url of [A, B]) {
      expect((await fetch(`${url}/health/live`)).status).toBe(200);
      const ready = await fetch(`${url}/health/ready`);
      expect(ready.status).toBe(200);
      expect(ready.headers.get('cache-control')).toBe('no-store');
      expect(await ready.json()).toMatchObject({
        status: 'degraded',
        shuttingDown: false,
        checks: { database: 'up', migrations: 'up', valkey: 'up', clamav: 'down' },
      });
    }
  });
});

describe('teleconsult across replicas', () => {
  test('doctor on A, patient on B: waiting room, admit, server-chosen initiator, offer/answer/ICE relayed', async () => {
    const appt = await db.su.appointment.create({
      data: {
        patientId: T.ids.patient as string,
        doctorId: T.ids.doctor as string,
        hospitalId: T.hospitalId,
        startsAt: new Date(Date.now() + 3_600_000),
        endsAt: new Date(Date.now() + 5_400_000),
        status: 'confirmed',
        consultationType: 'online',
      },
    });
    const doctor = socketFor(A, T.users.doctor);
    const patient = socketFor(B, T.users.patient);
    await Promise.all([once(doctor, 'connect'), once(patient, 'connect')]);

    const dj = await join(doctor, appt.id);
    expect(dj).toMatchObject({ ok: true, role: 'doctor', initiator: true, admitted: false, patientWaiting: false });
    const waiting = once<{ patientName: string }>(doctor, 'patient-waiting');
    const pj = await join(patient, appt.id);
    expect(pj).toMatchObject({ ok: true, role: 'patient', initiator: false, admitted: false });
    expect((await waiting).patientName).toBeTruthy();

    // Nothing is relayed before admission.
    let early = false;
    patient.once('webrtc-offer', () => (early = true));
    doctor.emit('webrtc-offer', { type: 'offer', sdp: 'too-early' });
    await new Promise((r) => setTimeout(r, 500));
    expect(early).toBe(false);

    const admittedA = once<{ initiator: string }>(doctor, 'admitted');
    const admittedB = once<{ initiator: string }>(patient, 'admitted');
    doctor.emit('admit');
    expect(await admittedA).toEqual({ initiator: 'doctor' });
    expect(await admittedB).toEqual({ initiator: 'doctor' });

    const offer = once<{ sdp: string }>(patient, 'webrtc-offer');
    doctor.emit('webrtc-offer', { type: 'offer', sdp: 'v=0 synthetic-offer' });
    expect((await offer).sdp).toBe('v=0 synthetic-offer');
    const answer = once<{ sdp: string }>(doctor, 'webrtc-answer');
    patient.emit('webrtc-answer', { type: 'answer', sdp: 'v=0 synthetic-answer' });
    expect((await answer).sdp).toBe('v=0 synthetic-answer');
    const ice = once<{ candidate: string }>(doctor, 'webrtc-ice');
    patient.emit('webrtc-ice', { candidate: 'candidate:1 1 udp 1 127.0.0.1 9 typ host' });
    expect((await ice).candidate).toContain('typ host');

    // A second patient tab on replica A replaces the first (on B), across replicas.
    const replaced = once(patient, 'replaced');
    const second = socketFor(A, T.users.patient);
    await once(second, 'connect');
    expect(await join(second, appt.id)).toMatchObject({ ok: true, admitted: true, initiator: false });
    await replaced;

    // A stranger cannot join.
    const stranger = socketFor(B, T.users.nurse);
    await once(stranger, 'connect');
    expect(await join(stranger, appt.id)).toMatchObject({ error: expect.any(String) });
  }, 60_000);
});

describe('limits and credentials', () => {
  test('a rate-limit tier is counted across replicas', async () => {
    const statuses: number[] = [];
    // The public directory uses the "search" tier: 60 per minute per caller.
    for (let i = 0; i < 61; i++) statuses.push((await fetch(`${i % 2 ? B : A}/api/v1/doctors?limit=1`)).status);
    expect(statuses.slice(0, 60).every((s) => s === 200)).toBe(true);
    expect(statuses[60]).toBe(429);
  }, 60_000);

  test('TURN credentials are short-lived and bound to the user', async () => {
    const res = await fetch(`${A}/api/v1/telemed/ice-servers`, { headers: { cookie: T.users.doctor.cookie } });
    expect(res.status).toBe(200);
    const { data } = (await res.json()) as {
      data: { iceServers: Array<{ urls: string[]; username?: string; credential?: string }>; expiresAt: string };
    };
    const turn = data.iceServers.find((s) => s.urls.some((u) => u.startsWith('turn:')));
    const [expiry, userId] = (turn?.username ?? '').split(':');
    expect(expiry).toMatch(/^\d+$/);
    expect(userId).toBe(T.users.doctor.userId);
    expect(turn?.credential).toBe(
      createHmac('sha1', TURN_SECRET)
        .update(turn?.username ?? '')
        .digest('base64'),
    );
    const ttl = new Date(data.expiresAt).getTime() - Date.now();
    expect(ttl).toBeGreaterThan(50 * 60_000);
    // Expiry has whole-second granularity and is read against this process's clock: allow 1 s.
    expect(ttl).toBeLessThanOrEqual(3_601_000);
    expect((await fetch(`${A}/api/v1/telemed/ice-servers`)).status).toBe(401);
  });
});
