// Gate 7 checks against the compose.test.yml stack (2 API replicas + 2 workers, production
// images, Linux containers). Bring the stack up first (see compose.test.yml), then:
//   node backend/scripts/gate7.mts
// Writes docs/validation/reports/raw/gate7-<date>.md and exits 1 if any check fails.
//   1. a reminder scheduled once is delivered once (2 workers)
//   2. teleconsult connects with doctor and patient on different replicas
//   3. the rate limit is global across replicas
//   4. SIGTERM during a request completes it (readiness flips first, exit 0)
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { PrismaClient } from '@prisma/client';
import { io as connect, type Socket } from 'socket.io-client';

const backend = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const root = resolve(backend, '..');
const rootEnv = dotenv.parse(readFileSync(join(root, '.env')));
const backendEnv = dotenv.parse(readFileSync(join(backend, '.env')));
// Sessions and CSRF tokens must be minted with the stack's KEK.
process.env.MV_KEK = backendEnv.MV_KEK;
delete process.env.REDIS_URL;
// Migrations run as the bootstrap superuser, as in dev and the integration tests (a fresh
// PostgreSQL 15+ gives ordinary roles no CREATE on schema public).
const OWNER = `postgresql://medivault:${encodeURIComponent(rootEnv.POSTGRES_PASSWORD ?? '')}@127.0.0.1:5434/medivault`;
const R1 = 'http://127.0.0.1:3012';
const R2 = 'http://127.0.0.1:3013';
const PROJECT = 'medivault-test';

const results: Array<{ check: string; ok: boolean; detail: string }> = [];
const record = (check: string, ok: boolean, detail: string) => {
  results.push({ check, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${check} — ${detail}`);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
const containers = (service: string) =>
  docker('ps', '-a', '--filter', `label=com.docker.compose.project=${PROJECT}`, '--filter',
    `label=com.docker.compose.service=${service}`, '--format', '{{.Names}}|{{.Ports}}')
    .split('\n')
    .filter(Boolean)
    .map((l) => ({ name: l.split('|')[0] as string, ports: l.split('|')[1] ?? '' }));

async function waitReady(url: string, ms = 180_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(1_000)) {
    try {
      const r = await fetch(`${url}/health/ready`);
      if (r.ok) return (await r.json()) as Record<string, unknown>;
    } catch {
      // starting
    }
  }
  throw new Error(`${url} never became ready`);
}

function once<T>(s: Socket, event: string, ms = 15_000) {
  return new Promise<T>((res, rej) => {
    const t = setTimeout(() => rej(new Error(`no ${event}`)), ms);
    s.once(event, (p: T) => {
      clearTimeout(t);
      res(p);
    });
  });
}

// ── setup ────────────────────────────────────────────────────────────────────
console.log('Migrating the test database…');
execFileSync(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['prisma', 'migrate', 'deploy'], {
  cwd: backend,
  env: { ...process.env, DATABASE_URL: OWNER },
  stdio: 'pipe',
  shell: process.platform === 'win32',
});
const ready = await Promise.all([waitReady(R1), waitReady(R2)]);
console.log(`Both replicas ready: ${JSON.stringify(ready.map((r) => r.checks))}`);
const su = new PrismaClient({ datasourceUrl: OWNER });
const { buildTenant } = await import('../tests/integration/helpers/world.ts');
const T = await buildTenant(su as never, `G${randomBytes(2).toString('hex').toUpperCase()}`);
const workers = containers('worker');

try {
  // ── 1. reminder delivered once ────────────────────────────────────────────
  {
    const due = Math.ceil((Date.now() + 75_000) / 60_000) * 60_000; // a minute ≥ 75 s away
    const hhmm = new Date(due + 5.5 * 3_600_000).toISOString().slice(11, 16);
    const rem = await su.medicationReminder.create({
      data: {
        patientUserId: T.users.patient.userId,
        patientId: T.ids.patient as string,
        medicineName: 'Synthetic gate medicine',
        frequency: 'OD',
        reminderTimes: [hhmm],
      },
    });
    console.log(`Reminder due at ${hhmm} IST; waiting for ${workers.length} workers…`);
    await sleep(due - Date.now() + 40_000);
    const rows = await su.outboxEvent.findMany({
      where: { dedupeKey: { startsWith: `reminder:${rem.id}:` } },
      select: { processedAt: true },
    });
    const notices = await su.notification.count({
      where: { userId: T.users.patient.userId, metadata: { path: ['reminderId'], equals: rem.id } },
    });
    record(
      'reminder scheduled once is delivered once',
      workers.length === 2 && rows.length === 1 && !!rows[0]?.processedAt && notices === 1,
      `${workers.length} workers; outbox rows ${rows.length} (delivered ${rows.filter((r) => r.processedAt).length}); in-app notifications ${notices}`,
    );
  }

  // ── 2. teleconsult across replicas ─────────────────────────────────────────
  {
    const appt = await su.appointment.create({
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
    const sock = (url: string, cookie: string) =>
      connect(url, { path: '/telemed', transports: ['websocket'], extraHeaders: { cookie } });
    const doctor = sock(R1, T.users.doctor.cookie);
    const patient = sock(R2, T.users.patient.cookie);
    try {
      await Promise.all([once(doctor, 'connect'), once(patient, 'connect')]);
      const join = (s: Socket) => new Promise<Record<string, unknown>>((r) => s.emit('join', { appointmentId: appt.id }, r));
      const dj = await join(doctor);
      const waiting = once(doctor, 'patient-waiting');
      const pj = await join(patient);
      await waiting;
      const admitted = Promise.all([once(doctor, 'admitted'), once(patient, 'admitted')]);
      doctor.emit('admit');
      await admitted;
      const offer = once<{ sdp: string }>(patient, 'webrtc-offer');
      doctor.emit('webrtc-offer', { type: 'offer', sdp: 'gate7-offer' });
      const answer = once<{ sdp: string }>(doctor, 'webrtc-answer');
      const gotOffer = await offer;
      patient.emit('webrtc-answer', { type: 'answer', sdp: 'gate7-answer' });
      const gotAnswer = await answer;
      record(
        'teleconsult connects across replicas',
        dj.initiator === true && pj.initiator === false && gotOffer.sdp === 'gate7-offer' && gotAnswer.sdp === 'gate7-answer',
        `doctor on ${R1}, patient on ${R2}: waiting room → admit → offer/answer relayed; initiator decided by the server`,
      );
    } finally {
      doctor.disconnect();
      patient.disconnect();
    }
  }

  // ── 3. rate limit global across replicas ──────────────────────────────────
  {
    const statuses: number[] = [];
    for (let i = 0; i < 61; i++) statuses.push((await fetch(`${i % 2 ? R2 : R1}/api/v1/doctors?limit=1`)).status);
    const ok = statuses.slice(0, 60).every((s) => s === 200) && statuses[60] === 429;
    record('rate limit is global across replicas', ok, `60 alternating requests → ${statuses.slice(0, 60).filter((s) => s === 200).length}×200; 61st → ${statuses[60]}`);
  }

  // ── 4. SIGTERM during a request completes it ──────────────────────────────
  {
    const api1 = containers('api').find((c) => c.ports.includes(':3012->'));
    const clamav = containers('clamav')[0];
    if (!api1 || !clamav) throw new Error('api replica on 3012 or clamav not found');
    docker('pause', clamav.name); // the upload's virus scan now waits: the request stays in flight
    const form = new FormData();
    form.append('file', new Blob([Buffer.from(`%PDF-1.4\n% gate7 ${Date.now()}\n%%EOF\n`)], { type: 'application/pdf' }), 'gate7.pdf');
    const started = Date.now();
    const upload = fetch(`${R1}/api/v1/records`, {
      method: 'POST',
      headers: { cookie: T.users.patient.cookie, 'x-csrf-token': T.users.patient.csrf },
      body: form,
    }).then(async (r) => ({ status: r.status, body: await r.text() }));
    await sleep(1_500);
    docker('kill', '--signal', 'SIGTERM', api1.name);
    await sleep(400);
    let readyDuringDrain = 0;
    try {
      readyDuringDrain = (await fetch(`${R1}/health/ready`)).status;
    } catch {
      readyDuringDrain = -1;
    }
    await sleep(1_500);
    docker('unpause', clamav.name);
    const res = await upload;
    let exit = '';
    for (let i = 0; i < 40 && !exit.startsWith('exited'); i++) {
      await sleep(500);
      exit = docker('inspect', '-f', '{{.State.Status}} {{.State.ExitCode}}', api1.name);
    }
    record(
      'SIGTERM during a request completes it',
      res.status === 201 && readyDuringDrain === 503 && exit === 'exited 0',
      `upload in flight ${Date.now() - started} ms across SIGTERM → ${res.status}; /health/ready during drain → ${readyDuringDrain}; container ${exit}`,
    );
    docker('start', api1.name);
    await waitReady(R1);
  }
} catch (err) {
  record('gate run', false, (err as Error).message);
} finally {
  await su.$disconnect();
}

const day = new Date().toISOString().slice(0, 10);
const out = join(root, 'docs', 'validation', 'reports', 'raw', `gate7-${day}.md`);
mkdirSync(dirname(out), { recursive: true });
writeFileSync(
  out,
  `# Gate 7 raw results — ${new Date().toISOString()}\n\nStack: compose.yml + compose.test.yml (production images, 2 API replicas, 2 workers).\n\n| Check | Result | Detail |\n|---|---|---|\n${results
    .map((r) => `| ${r.check} | ${r.ok ? 'PASS' : 'FAIL'} | ${r.detail} |`)
    .join('\n')}\n`,
);
console.log(`\nReport: ${out}`);
process.exit(results.every((r) => r.ok) ? 0 : 1);
