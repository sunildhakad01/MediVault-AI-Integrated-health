// V7 performance (brief §0.2 V7, §6 Phase 13): the "OPD surge" profile (load/opd-surge.mjs) against
// the compose test stack's 2 API replicas. Builds one synthetic hospital — receptionists, nurses,
// doctors (with schedules and open encounters), administrators, patients (with care-team consent) —
// mints their sessions, runs k6 from inside the stack's network and reports p95 read / write and
// the error rate against the targets, with the hardware it ran on.
// Stop the dev stack first (shared network name), then with the test stack up:
//   SCALE=1 RAMP=15m HOLD=20m node backend/scripts/v7-opd-surge.mts
// SCALE multiplies the brief's mix (100 / 300 / 100 / 50 / 500); a lab that cannot hold it runs the
// highest stable level and the report says so. Writes docs/validation/reports/raw/v7-opd-surge-<date>.md
// (+ .json); exits 1 if a target is missed.
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cpus, totalmem } from 'node:os';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { PrismaClient, type Role } from '@prisma/client';

const backend = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const root = resolve(backend, '..');
const rootEnv = dotenv.parse(readFileSync(join(root, '.env')));
const backendEnv = dotenv.parse(readFileSync(join(backend, '.env')));
process.env.MV_KEK = backendEnv.MV_KEK; // sessions and CSRF tokens are minted with the stack's KEK
delete process.env.REDIS_URL;
const OWNER = `postgresql://medivault:${encodeURIComponent(rootEnv.POSTGRES_PASSWORD ?? '')}@127.0.0.1:5434/medivault`;
const PROJECT = 'medivault-test';
const K6 = 'grafana/k6:1.3.0@sha256:3ddc8b1a33a2c3d8edc6e99b6a762ae36cba08788463458f5e6a7703e14eb77d';
const SCALE = Number(process.env.SCALE || 1);
/** The full profile reports as v7-opd-surge-<date>; a lower level as -stable-; the soak (SOAK=1, brief: 30 % for 4 h) as v7-soak-<date>. */
const REPORT = process.env.SOAK ? 'v7-soak' : SCALE >= 1 ? 'v7-opd-surge' : 'v7-opd-surge-stable';
const RAMP = process.env.RAMP || '15m';
const HOLD = process.env.HOLD || '20m';
const MIX = { receptionist: 100, nurse: 300, doctor: 100, admin: 50, patient: 500 };
const n = (role: keyof typeof MIX) => Math.max(1, Math.round(MIX[role] * SCALE));
const ENCOUNTERS_PER_DOCTOR = 3;

const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
if (docker('ps', '-q', '--filter', 'label=com.docker.compose.project=medivault'))
  throw new Error('The dev stack is running; it shares the network name. Stop it first.');
const apis = docker('ps', '--filter', `label=com.docker.compose.project=${PROJECT}`, '--filter', 'label=com.docker.compose.service=api', '--format', '{{.Names}}')
  .split('\n')
  .filter(Boolean)
  .sort();
if (apis.length < 2) throw new Error(`expected 2 API replicas, found ${apis.length}`);
const network = docker('inspect', '-f', '{{range $k, $v := .NetworkSettings.Networks}}{{$k}}{{end}}', apis[0] as string);

execFileSync(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['prisma', 'migrate', 'deploy'], {
  cwd: backend,
  env: { ...process.env, DATABASE_URL: OWNER },
  stdio: 'pipe',
  shell: process.platform === 'win32',
});
const su = new PrismaClient({ datasourceUrl: OWNER });
const { sessionFor } = await import('../tests/integration/helpers/world.ts');
const { grantConsent } = await import('../src/platform/consent/grants.ts');
type Session = Awaited<ReturnType<typeof sessionFor>>;
const tag = randomBytes(3).toString('hex').toUpperCase();

// ── the synthetic hospital ───────────────────────────────────────────────────
console.log(`Building hospital V7-${tag} at SCALE=${SCALE}…`);
const hospital = await su.hospital.create({
  data: { name: `V7 Surge Hospital ${tag} (synthetic)`, email: `v7.${tag.toLowerCase()}@test.invalid`, registrationNumber: `V7-${tag}`, status: 'approved', isActive: true },
});
let seq = 0;
async function staff(role: Role) {
  const u = await su.user.create({
    data: { role, email: `v7.${role}.${tag.toLowerCase()}.${++seq}@test.invalid`, passwordHash: 'x'.repeat(60), isEmailVerified: true },
  });
  await su.hospitalMembership.create({ data: { userId: u.userId, hospitalId: hospital.id, role } });
  return sessionFor(su as never, u.userId, role as never, hospital.id);
}
const cred = (s: Session) => ({ cookie: s.cookie, csrf: s.csrf });

const receptionists: Session[] = [];
for (let i = 0; i < n('receptionist'); i++) receptionists.push(await staff('receptionist'));
const nurses: Session[] = [];
for (let i = 0; i < n('nurse'); i++) nurses.push(await staff('nurse'));
const admins: Session[] = [];
for (let i = 0; i < n('admin'); i++) admins.push(await staff('hospital_admin'));

const patients: Array<{ id: string; userId: string; s: Session }> = [];
for (let i = 0; i < n('patient'); i++) {
  const u = await su.user.create({ data: { role: 'patient', email: `v7.patient.${tag.toLowerCase()}.${i}@test.invalid`, pinHash: 'x'.repeat(60), isEmailVerified: true } });
  const p = await su.patient.create({
    data: { userId: u.userId, fullName: `V7 Patient ${tag} ${i}`, phone: `+919${String(100_000_000 + i).slice(-9)}`, dob: new Date('1980-01-01'), gender: 'Other' },
  });
  // The hospital's care team (nurses at the desk) may read this patient's records.
  await grantConsent(su as never, { patientId: p.id, granteeHospitalId: hospital.id, actorUserId: u.userId });
  patients.push({ id: p.id, userId: u.userId, s: await sessionFor(su as never, u.userId, 'patient' as never, null) });
}

const doctors: Array<{ s: Session; doctorId: string; encounterIds: string[] }> = [];
for (let i = 0; i < n('doctor'); i++) {
  const s = await staff('doctor');
  const d = await su.doctor.create({
    data: {
      userId: s.userId, fullName: `V7 Doctor ${tag} ${i}`, email: `v7.doc.${tag.toLowerCase()}.${i}@test.invalid`, hospitalId: hospital.id,
      status: 'approved', isApproved: true, degree: 'MBBS', professionType: 'MEDICAL_PRACTITIONER', specialization: 'General Medicine',
    },
  });
  // Every day 08:00–20:00 IST in 15-minute slots.
  await su.doctorAvailability.createMany({
    data: Array.from({ length: 7 }, (_, dayOfWeek) => ({ doctorId: d.id, dayOfWeek, startMinute: 480, endMinute: 1200, slotDurationMinutes: 15 })),
  });
  doctors.push({ s, doctorId: d.id, encounterIds: [] });
}

/** One API call from this process (replica 1, published on 3012). */
async function call(s: Session, method: string, path: string, body?: unknown) {
  const r = await fetch(`http://127.0.0.1:3012${path}`, {
    method,
    headers: { 'content-type': 'application/json', Cookie: s.cookie, 'X-CSRF-Token': s.csrf, 'Idempotency-Key': randomBytes(12).toString('hex') },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  const json = (await r.json().catch(() => ({}))) as { data?: { id?: string }; error?: { message?: string } };
  if (!r.ok) throw new Error(`${method} ${path} → ${r.status} ${json.error?.message ?? ''}`);
  return json.data;
}

// Each doctor has three patients in an open encounter (consented, from today's appointments).
console.log('Opening encounters…');
for (const [j, d] of doctors.entries()) {
  for (let k = 0; k < ENCOUNTERS_PER_DOCTOR; k++) {
    const p = patients[(j * ENCOUNTERS_PER_DOCTOR + k) % patients.length] as (typeof patients)[number];
    const startsAt = new Date(Date.now() - (k + 1) * 3_600_000);
    const appt = await su.appointment.create({
      data: { patientId: p.id, doctorId: d.doctorId, hospitalId: hospital.id, startsAt, endsAt: new Date(startsAt.getTime() + 900_000), status: 'confirmed', reason: 'V7 synthetic' },
    });
    await grantConsent(su as never, { patientId: p.id, granteeUserId: d.s.userId, sourceAppointmentId: appt.id, actorUserId: p.userId });
    const enc = await call(d.s, 'POST', '/api/v1/encounters', { appointmentId: appt.id });
    d.encounterIds.push(enc?.id as string);
  }
}

// The web app's heartbeat keeps a signed-in staff session from locking (5 min) or idling out
// (15 min); here the driver does it for every staff session whose VU has not started yet.
const staffSessionIds = [...receptionists, ...nurses, ...admins, ...doctors.map((d) => d.s)].map((s) => s.session.id);
const heartbeat = setInterval(() => {
  void su.authSession
    .updateMany({ where: { id: { in: staffSessionIds }, revokedAt: null }, data: { lastSeenAt: new Date(), idleExpiresAt: new Date(Date.now() + 14 * 60_000) } })
    .catch((e: Error) => console.error(`heartbeat: ${e.message}`));
}, 120_000);

// ── k6 ───────────────────────────────────────────────────────────────────────
// The full path: Docker cannot mount a Windows 8.3 short path.
const work = realpathSync.native(mkdtempSync(join(tmpdir(), 'mv-v7-'))); // session tokens: deleted at the end
writeFileSync(
  join(work, 'users.json'),
  JSON.stringify({
    apis: apis.map((a) => `http://${a}:3002`),
    hospitalId: hospital.id,
    patientIds: patients.map((p) => p.id),
    doctorIds: doctors.map((d) => d.doctorId),
    receptionists: receptionists.map(cred),
    nurses: nurses.map(cred),
    admins: admins.map(cred),
    patients: patients.map((p) => cred(p.s)),
    doctors: doctors.map((d) => ({ ...cred(d.s), doctorId: d.doctorId, encounterIds: d.encounterIds })),
  }),
);

// Peak CPU / memory of the API, worker and database containers, sampled each minute.
const peaks: Record<string, { cpu: number; memMiB: number }> = {};
const memSeries: Record<string, Array<{ at: number; memMiB: number }>> = {};
const parseMiB = (s: string) => {
  const [v, u] = [parseFloat(s), s.replace(/[\d.\s]/g, '')];
  return u.startsWith('GiB') ? v * 1024 : u.startsWith('KiB') ? v / 1024 : v;
};
const sample = setInterval(() => {
  try {
    const lines = docker('stats', '--no-stream', '--format', '{{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}').split('\n');
    for (const l of lines) {
      const [name, cpu, mem] = l.split('\t');
      if (!name || !/-(api|worker|postgres|valkey)-\d+$/.test(name)) continue;
      const c = parseFloat(cpu ?? '0');
      const m = parseMiB((mem ?? '0MiB').split('/')[0]?.trim() ?? '0MiB');
      const p = (peaks[name] ??= { cpu: 0, memMiB: 0 });
      p.cpu = Math.max(p.cpu, c);
      p.memMiB = Math.max(p.memMiB, m);
      (memSeries[name] ??= []).push({ at: Date.now(), memMiB: m });
    }
  } catch {
    // a missed sample is not a result
  }
}, 60_000);

// Not exercised by this profile, and on one machine their memory belongs to what is measured.
const STOPPED = ['clamav', 'grafana', 'web'];
for (const c of STOPPED) docker('stop', `${PROJECT}-${c}-1`);

// A restart under the soak would hide a leak or a crash behind healthy numbers.
const restartCounts = () =>
  Object.fromEntries(
    docker('ps', '-a', '--filter', `name=${PROJECT}-`, '--format', '{{.Names}}')
      .split('\n')
      .filter((c) => /-(api|worker|postgres|valkey)-\d+$/.test(c))
      .map((c) => [c, Number(docker('inspect', c, '--format', '{{.RestartCount}}'))]),
  );
const restartsBefore = restartCounts();

const started = new Date();
console.log(`k6: ${Object.keys(MIX).map((r) => `${n(r as keyof typeof MIX)} ${r}`).join(', ')}; ramp ${RAMP}, hold ${HOLD}`);
const exit = await new Promise<number>((done) => {
  const k = spawn(
    'docker',
    ['run', '--rm', '--network', network, '-v', `${join(root, 'load')}:/load:ro`, '-v', `${work}:/data`, K6, 'run', '-e', 'USERS=/data/users.json', '-e', `SCALE=${SCALE}`, '-e', `RAMP=${RAMP}`, '-e', `HOLD=${HOLD}`, '/load/opd-surge.mjs'],
    { stdio: ['ignore', 'inherit', 'inherit'] },
  );
  k.on('exit', (code) => done(code ?? 1));
});
clearInterval(heartbeat);
clearInterval(sample);
const finished = new Date();
for (const c of STOPPED) docker('start', `${PROJECT}-${c}-1`);

interface Metric { values: Record<string, number> }
let summary: { metrics: Record<string, Metric> } | null = null;
try {
  summary = JSON.parse(readFileSync(join(work, 'summary.json'), 'utf8'));
} catch (err) {
  console.error(`no k6 summary: ${(err as Error).message}`);
}
rmSync(work, { recursive: true, force: true });
await su.$disconnect();

// ── report ───────────────────────────────────────────────────────────────────
const m = (name: string, stat: string) => summary?.metrics[name]?.values[stat];
const readP95 = m('http_req_duration{kind:read}', 'p(95)');
const writeP95 = m('http_req_duration{kind:write}', 'p(95)');
const errorRate = m('http_req_failed', 'rate');
const requests = m('http_reqs', 'count') ?? 0;
const rps = m('http_reqs', 'rate') ?? 0;
// Sealing must keep up with the writes: the alert fires above 60 s (AuditSealLag); rows wait 30 s to settle.
const seconds = Math.ceil((finished.getTime() - started.getTime()) / 1000);
const lagQuery = new URLSearchParams({ query: `max(max_over_time(mv_audit_unsealed_oldest_seconds{table="access_audit"}[${seconds}s]))`, time: String(finished.getTime() / 1000) });
const lagBody = (await (await fetch(`http://127.0.0.1:9090/api/v1/query?${lagQuery}`).catch(() => null))?.json().catch(() => null)) as { data?: { result?: Array<{ value: [number, string] }> } } | null;
const sealLag = lagBody?.data?.result?.[0] ? Number(lagBody.data.result[0].value[1]) : undefined;
const durationSeconds = (d: string) => {
  const match = d.match(/^(\d+)(s|m|h)$/);
  if (!match) throw new Error(`unreadable duration ${d}`);
  return Number(match[1]) * { s: 1, m: 60, h: 3600 }[match[2] as 's' | 'm' | 'h'];
};
// What a soak is for: drift, not the averages. The brief names no limit; these are this lab's (DECISIONS 2026-11-04).
const soakChecks: Array<{ check: string; ok: boolean; detail: string }> = [];
if (process.env.SOAK) {
  const planned = durationSeconds(RAMP) + durationSeconds(HOLD);
  soakChecks.push({ check: 'the whole soak ran', ok: seconds >= planned, detail: `${(seconds / 3600).toFixed(2)} h of ${(planned / 3600).toFixed(2)} h` });
  const restartsAfter = restartCounts();
  const restarted = Object.entries(restartsAfter).filter(([c, count]) => count !== restartsBefore[c]);
  soakChecks.push({
    check: 'no API, worker, database or Valkey container restarted',
    ok: restarted.length === 0 && Object.keys(restartsAfter).length > 0,
    detail: restarted.length ? restarted.map(([c, count]) => `${c}: ${restartsBefore[c]} → ${count}`).join(', ') : `${Object.keys(restartsAfter).length} containers, 0 restarts`,
  });
  // The first hour after the ramp against the last hour.
  const holdStart = started.getTime() + durationSeconds(RAMP) * 1000;
  const window = (name: string, from: number, to: number) => {
    const v = (memSeries[name] ?? []).filter((x) => x.at >= from && x.at < to).map((x) => x.memMiB);
    return v.length ? v.reduce((a, b) => a + b, 0) / v.length : undefined;
  };
  const growth = Object.keys(memSeries)
    .filter((c) => /-(api|worker)-\d+$/.test(c))
    .sort()
    .map((c) => ({ c, first: window(c, holdStart, holdStart + 3_600_000), last: window(c, finished.getTime() - 3_600_000, finished.getTime()) }));
  soakChecks.push({
    check: 'API and worker memory: last hour ≤ 1.25 × first hour of the hold',
    ok: growth.length > 0 && growth.every((g) => g.first !== undefined && g.last !== undefined && g.last <= g.first * 1.25),
    detail: growth.map((g) => `${g.c.replace(`${PROJECT}-`, '')} ${g.first?.toFixed(0) ?? '—'} → ${g.last?.toFixed(0) ?? '—'} MiB`).join(', ') || 'no samples',
  });
  const p95At = async (at: number) => {
    const q = new URLSearchParams({ query: 'histogram_quantile(0.95, sum by (le) (rate(mv_http_request_duration_seconds_bucket[1h])))', time: String(at / 1000) });
    const body = (await (await fetch(`http://127.0.0.1:9090/api/v1/query?${q}`).catch(() => null))?.json().catch(() => null)) as { data?: { result?: Array<{ value: [number, string] }> } } | null;
    const v = body?.data?.result?.[0]?.value[1];
    return v === undefined ? undefined : Number(v) * 1000;
  };
  const p95First = await p95At(holdStart + 3_600_000);
  const p95Last = await p95At(finished.getTime());
  soakChecks.push({
    check: 'API p95: last hour ≤ 1.5 × first hour of the hold',
    ok: p95First !== undefined && p95Last !== undefined && p95Last <= p95First * 1.5,
    detail: `${p95First?.toFixed(0) ?? '—'} → ${p95Last?.toFixed(0) ?? '—'} ms (server side, all routes)`,
  });
}
const results = [
  { check: 'p95 read ≤ 1 s', ok: readP95 !== undefined && readP95 <= 1000, detail: `${readP95?.toFixed(0) ?? '—'} ms (p50 ${m('http_req_duration{kind:read}', 'p(50)')?.toFixed(0) ?? '—'}, p99 ${m('http_req_duration{kind:read}', 'p(99)')?.toFixed(0) ?? '—'}; ${m('http_req_duration{kind:read}', 'count') ?? 0} reads)` },
  { check: 'p95 write ≤ 2.5 s', ok: writeP95 !== undefined && writeP95 <= 2500, detail: `${writeP95?.toFixed(0) ?? '—'} ms (p50 ${m('http_req_duration{kind:write}', 'p(50)')?.toFixed(0) ?? '—'}, p99 ${m('http_req_duration{kind:write}', 'p(99)')?.toFixed(0) ?? '—'}; ${m('http_req_duration{kind:write}', 'count') ?? 0} writes)` },
  { check: 'error rate < 0.1 %', ok: errorRate !== undefined && errorRate < 0.001, detail: `${errorRate === undefined ? '—' : (errorRate * 100).toFixed(3)} % of ${requests} requests (409 slot / version conflicts are answers: ${m('expected_conflicts', 'count') ?? 0}; 429: ${m('status_429', 'count') ?? 0}; 5xx: ${m('status_5xx', 'count') ?? 0})` },
  { check: 'audit sealing keeps up: oldest unsealed row ≤ 2 min', ok: sealLag !== undefined && sealLag <= 120, detail: sealLag === undefined ? 'no reading (is Prometheus up?)' : `peak ${sealLag.toFixed(0)} s (Prometheus)` },
  ...soakChecks,
];
const targetVus = Object.values(MIX).reduce((a, b) => a + b, 0);
const vus = Object.keys(MIX).reduce((a, r) => a + n(r as keyof typeof MIX), 0);
const day = new Date().toISOString().slice(0, 10);
const head = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
const out = join(root, 'docs', 'validation', 'reports', 'raw');
mkdirSync(out, { recursive: true });
const hardware = {
  host: `${cpus()[0]?.model ?? 'unknown CPU'}, ${cpus().length} logical CPUs, ${(totalmem() / 2 ** 30).toFixed(1)} GiB RAM`,
  docker: docker('info', '--format', '{{.OperatingSystem}}, {{.NCPU}} CPUs, {{.MemTotal}} bytes'),
};
writeFileSync(join(out, `${REPORT}-${day}.json`), `${JSON.stringify({ head, scale: SCALE, ramp: RAMP, hold: HOLD, vus, apis, hardware, peaks, k6Exit: exit, started, finished, results, metrics: summary?.metrics }, null, 2)}\n`);
writeFileSync(
  join(out, `${REPORT}-${day}.md`),
  [
    `# V7 OPD surge — ${day} (generated by backend/scripts/v7-opd-surge.mts at ${head})`,
    '',
    `compose.test.yml stack, ${apis.length} API replicas (${apis.join(', ')}), k6 inside the stack network (load/opd-surge.mjs).`,
    `Mix at SCALE=${SCALE}: ${Object.keys(MIX).map((r) => `${n(r as keyof typeof MIX)} ${r}s`).join(', ')} — ${vus} VUs (the brief's target is ${targetVus}). Ramp ${RAMP}, hold ${HOLD}${HOLD !== '60m' ? ' (the brief allows a 20-minute hold when lab time is limited)' : ''}. ${started.toISOString()} → ${finished.toISOString()}.`,
    `Each VU acts every 2–6 s with its own client address; ${requests} requests, ${rps.toFixed(1)} per second on average.`,
    '',
    `Hardware: ${hardware.host}; Docker: ${hardware.docker}. The database, Valkey, backup archiving, observability, both replicas, workers and k6 all share this machine; ${STOPPED.join(', ')} were stopped for the run (not exercised by the profile).`,
    '',
    '| Target | Result | Measured |',
    '|---|---|---|',
    ...results.map((r) => `| ${r.check} | ${r.ok ? 'PASS' : 'FAIL'} | ${r.detail} |`),
    '',
    '## Peak container use (sampled each minute)',
    '',
    '| Container | CPU % (100 = one core) | Memory MiB |',
    '|---|---|---|',
    ...Object.entries(peaks).sort().map(([k, v]) => `| ${k} | ${v.cpu.toFixed(0)} | ${v.memMiB.toFixed(0)} |`),
    '',
    SCALE < 1 ? `**Not the full profile:** SCALE=${SCALE} (${vus} of ${targetVus} VUs). The gap is recorded in STATUS.` : '',
    '',
  ].join('\n'),
);
const failed = results.filter((r) => !r.ok);
console.log(`\n${failed.length ? `${failed.length} FAILED` : 'ALL TARGETS MET'} — docs/validation/reports/raw/${REPORT}-${day}.md`);
process.exit(failed.length || exit !== 0 ? 1 : 0);
