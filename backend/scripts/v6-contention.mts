// V6 data integrity under concurrency (brief §0.2, Phase 13) with k6 against the compose test
// stack's 2 API replicas: 200 bookings on 10 slots → exactly 10; 50 admissions to one bed → 1;
// a double payment → 1 settlement; a replayed payment webhook → applied once; a double prescription
// submit → 1 row. Every request of a scenario is sent at the same moment (load/fire-together.mjs),
// alternating between the replicas; the database decides the result.
// Stop the dev stack first (shared network name), then:
//   docker compose -p medivault-test -f compose.yml -f compose.test.yml up -d --build \
//     postgres valkey clamav mailpit api worker
//   node backend/scripts/v6-contention.mts
// Writes docs/validation/reports/raw/v6-contention-<date>.md (+ .json); exits 1 if a check fails.
import { execFileSync } from 'node:child_process';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { PrismaClient } from '@prisma/client';

const backend = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const root = resolve(backend, '..');
const rootEnv = dotenv.parse(readFileSync(join(root, '.env')));
const backendEnv = dotenv.parse(readFileSync(join(backend, '.env')));
process.env.MV_KEK = backendEnv.MV_KEK; // sessions and CSRF tokens are minted with the stack's KEK
delete process.env.REDIS_URL;
const OWNER = `postgresql://medivault:${encodeURIComponent(rootEnv.POSTGRES_PASSWORD ?? '')}@127.0.0.1:5434/medivault`;
const PROJECT = 'medivault-test';
const K6 = 'grafana/k6:1.3.0@sha256:3ddc8b1a33a2c3d8edc6e99b6a762ae36cba08788463458f5e6a7703e14eb77d';
/** compose.test.yml sets this lab-only value on the API (never a real gateway secret). */
const WEBHOOK_SECRET = 'lab-webhook-secret-not-a-real-key';

const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
const results: Array<{ check: string; ok: boolean; detail: string }> = [];
const record = (check: string, ok: boolean, detail: string) => {
  results.push({ check, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${check} — ${detail}`);
};

if (docker('ps', '-q', '--filter', 'label=com.docker.compose.project=medivault'))
  throw new Error('The dev stack is running; it shares the network name. Stop it first.');
const apis = docker(
  'ps',
  '--filter',
  `label=com.docker.compose.project=${PROJECT}`,
  '--filter',
  'label=com.docker.compose.service=api',
  '--format',
  '{{.Names}}',
)
  .split('\n')
  .filter(Boolean);
if (apis.length < 2) throw new Error(`expected 2 API replicas, found ${apis.length}`);
const network = docker(
  'inspect',
  '-f',
  '{{range $k, $v := .NetworkSettings.Networks}}{{$k}}{{end}}',
  apis[0] as string,
);
const base = (i: number) => `http://${apis[i % apis.length]}:3002`;

execFileSync(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['prisma', 'migrate', 'deploy'], {
  cwd: backend,
  env: { ...process.env, DATABASE_URL: OWNER },
  stdio: 'pipe',
  shell: process.platform === 'win32',
});
const su = new PrismaClient({ datasourceUrl: OWNER });
const { buildTenant, sessionFor } = await import('../tests/integration/helpers/world.ts');
const { grantConsent } = await import('../src/platform/consent/grants.ts');
type Session = Awaited<ReturnType<typeof sessionFor>>;
const tag = randomBytes(2).toString('hex').toUpperCase();
const A = await buildTenant(su as never, `V6${tag}`);

interface Req {
  method: string;
  url: string;
  headers?: Record<string, string>;
  body?: unknown;
}
const as = (s: Session, i: number, method: string, path: string, body?: unknown, key = randomUUID()): Req => ({
  method,
  url: `${base(i)}${path}`,
  headers: { Cookie: s.cookie, 'X-CSRF-Token': s.csrf, 'Idempotency-Key': key },
  ...(body !== undefined && { body }),
});
/** One API call from this process, to set up a scenario (replica 1, published on 3012). */
async function call(s: Session, method: string, path: string, body?: unknown) {
  const r = await fetch(`http://127.0.0.1:3012${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      Cookie: s.cookie,
      'X-CSRF-Token': s.csrf,
      'Idempotency-Key': randomUUID(),
    },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  const json = (await r.json().catch(() => ({}))) as { data?: unknown; error?: { message?: string } };
  if (!r.ok) throw new Error(`${method} ${path} → ${r.status} ${json.error?.message ?? ''}`);
  return json.data as Record<string, unknown> & Array<Record<string, unknown>>;
}

// The full path: Docker cannot mount a Windows 8.3 short path (C:\Users\ABCDEF~1\…).
const work = realpathSync.native(mkdtempSync(join(tmpdir(), 'mv-v6-')));
interface Line {
  i: number;
  status: number;
  replayed: boolean;
  code: string;
  outcome: string;
}
function fire(scenario: string, reqs: Req[]): Line[] {
  writeFileSync(join(work, 'requests.json'), JSON.stringify(reqs));
  let out = '';
  try {
    out = execFileSync(
      'docker',
      [
        'run',
        '--rm',
        '--network',
        network,
        '-v',
        `${join(root, 'load')}:/load:ro`,
        '-v',
        `${work}:/data`,
        K6,
        'run',
        '--quiet',
        '--log-format',
        'raw',
        '-e',
        'REQUESTS=/data/requests.json',
        '-e',
        `SCENARIO=${scenario}`,
        '/load/fire-together.mjs',
      ],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 32 * 1024 * 1024 },
    );
  } catch (err) {
    out = `${(err as { stdout?: string }).stdout ?? ''}${(err as { stderr?: string }).stderr ?? ''}`;
  }
  const lines = `${out}`.split('\n').filter((l) => l.startsWith('RESULT '));
  return lines.map((l) => {
    const [, i, status, replayed, code, outcome] = l.trim().split(' ');
    return {
      i: Number(i),
      status: Number(status),
      replayed: replayed === 'true',
      code: code ?? '-',
      outcome: outcome ?? '-',
    };
  });
}
const tally = (ls: Line[]) =>
  Object.entries(
    ls.reduce<Record<string, number>>(
      (m, l) => (
        (m[`${l.status}${l.code !== '-' ? ` ${l.code}` : ''}${l.replayed ? ' replayed' : ''}`] =
          (m[`${l.status}${l.code !== '-' ? ` ${l.code}` : ''}${l.replayed ? ' replayed' : ''}`] ?? 0) + 1),
        m
      ),
      {},
    ),
  )
    .map(([k, n]) => `${n}× ${k}`)
    .join(', ');
const no5xx = (ls: Line[]) => ls.every((l) => l.status > 0 && l.status < 500);

try {
  // ── 1. 200 bookings on 10 slots ───────────────────────────────────────────
  await call(A.users.doctor, 'PUT', `/api/v1/availability/${A.ids.doctor}`, {
    schedule: [{ dayOfWeek: 4, startTime: '09:00', endTime: '14:00', slotDurationMinutes: 30 }],
  });
  const d = new Date(Date.now() + 3 * 86_400_000);
  while (d.getUTCDay() !== 4) d.setUTCDate(d.getUTCDate() + 1);
  const thu = d.toISOString().slice(0, 10);
  const slots = Array.from(
    { length: 10 },
    (_, i) => `${String(9 + Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`,
  );
  const patients: Session[] = [];
  for (let i = 0; i < 200; i++) {
    const u = await su.user.create({
      data: {
        userId: `MV-V6${tag}-${i}`,
        role: 'patient',
        email: `v6.${tag}.${i}@test.invalid`,
        pinHash: 'x'.repeat(60),
      },
    });
    await su.patient.create({
      data: { userId: u.userId, fullName: `V6 Patient ${i}`, phone: `+91931${String(i).padStart(7, '0')}` },
    });
    patients.push(await sessionFor(su as never, u.userId, 'patient', null));
  }
  const bookings = fire(
    'bookings',
    patients.map((s, i) =>
      as(s, i, 'POST', '/api/v1/appointments', {
        doctorId: A.ids.doctor,
        date: thu,
        slotStart: slots[i % 10],
        reason: 'V6 contention',
      }),
    ),
  );
  const from = new Date(`${thu}T00:00:00+05:30`);
  const booked = await su.appointment.count({
    where: {
      doctorId: A.ids.doctor,
      startsAt: { gte: from, lt: new Date(from.getTime() + 86_400_000) },
      status: { not: 'cancelled' },
    },
  });
  record(
    '200 VUs on 10 slots → exactly 10 bookings',
    booked === 10 &&
      bookings.filter((l) => l.status === 201).length === 10 &&
      no5xx(bookings) &&
      bookings.length === 200,
    `${booked} appointments in the database; responses: ${tally(bookings)}`,
  );

  // ── 2. 50 admissions to one bed ───────────────────────────────────────────
  const ward = await call(A.users.hospital_admin, 'POST', '/api/v1/beds/wards', {
    name: `V6 Ward ${tag}`,
    type: 'general',
    totalBeds: 1,
  });
  const [bed] = (await call(A.users.nurse, 'GET', `/api/v1/beds?wardId=${ward.id}`)) as unknown as Array<{ id: string }>;
  const admits = [];
  for (let i = 0; i < 50; i++)
    admits.push(
      await su.patient.create({ data: { fullName: `V6 Admit ${i}`, phone: `+91941${String(i).padStart(7, '0')}` } }),
    );
  const admitted = fire(
    'admissions',
    admits.map((p, i) =>
      as(A.users.nurse, i, 'POST', `/api/v1/beds/${bed?.id}/admit`, {
        patientId: p.uniquePatientId,
        reason: 'Observation',
      }),
    ),
  );
  const inBed = await su.bedAdmission.count({ where: { bedId: bed?.id } });
  record(
    '50 parallel admissions to one bed → exactly 1',
    inBed === 1 && admitted.filter((l) => l.status === 200).length === 1 && no5xx(admitted),
    `${inBed} admission in the database; responses: ${tally(admitted)}`,
  );

  // ── 3. double payment ─────────────────────────────────────────────────────
  const patientRow = await su.patient.findUniqueOrThrow({ where: { id: A.ids.patient } });
  const inv = await call(A.users.billing_staff, 'POST', '/api/v1/invoices', {
    patientId: patientRow.uniquePatientId,
    lineItems: [{ service: 'Consultation', qty: 1, unitPricePaise: 50000 }],
    gstRateBp: 0,
  });
  const same = randomUUID();
  const pays = fire('payment', [
    as(A.users.billing_staff, 0, 'POST', `/api/v1/invoices/${inv.id}/payments`, {
      method: 'upi',
      reference: '601234567890',
    }),
    as(A.users.billing_staff, 1, 'POST', `/api/v1/invoices/${inv.id}/payments`, {
      method: 'upi',
      reference: '601234567891',
    }),
    as(
      A.users.billing_staff,
      0,
      'POST',
      `/api/v1/invoices/${inv.id}/payments`,
      { method: 'upi', reference: '601234567892' },
      same,
    ),
    as(
      A.users.billing_staff,
      1,
      'POST',
      `/api/v1/invoices/${inv.id}/payments`,
      { method: 'upi', reference: '601234567892' },
      same,
    ),
  ]);
  const captured = await su.invoicePayment.count({ where: { invoiceId: inv.id as string, status: 'captured' } });
  record(
    'A double payment (two keys, and one key twice, on both replicas) → 1 settlement',
    captured === 1 && pays.filter((l) => l.status < 300 && !l.replayed).length === 1 && no5xx(pays),
    `${captured} captured payment; responses: ${tally(pays)}`,
  );

  // ── 4. replayed webhook ───────────────────────────────────────────────────
  const inv2 = await call(A.users.billing_staff, 'POST', '/api/v1/invoices', {
    patientId: patientRow.uniquePatientId,
    lineItems: [{ service: 'Consultation', qty: 1, unitPricePaise: 50000 }],
    gstRateBp: 0,
  });
  const orderId = `order_${randomUUID().slice(0, 12)}`;
  await su.invoicePayment.create({
    data: {
      invoiceId: inv2.id as string,
      hospitalId: A.hospitalId,
      amountPaise: inv2.totalPaise as number,
      method: 'razorpay',
      status: 'created',
      gatewayOrderId: orderId,
      recordedBy: A.users.patient.userId,
    },
  });
  const hook = (i: number, eventId: string): Req => {
    const body = {
      event: 'payment.captured',
      payload: { payment: { entity: { id: `pay_${eventId}`, order_id: orderId, amount: inv2.totalPaise } } },
    };
    return {
      method: 'POST',
      url: `${base(i)}/api/v1/payments/webhook/razorpay`,
      headers: {
        'X-Razorpay-Event-Id': eventId,
        'X-Razorpay-Signature': createHmac('sha256', WEBHOOK_SECRET).update(JSON.stringify(body)).digest('hex'),
      },
      body,
    };
  };
  const hooks = fire('webhook', [
    ...Array.from({ length: 20 }, (_, i) => hook(i, 'evt_v6_replayed')),
    ...Array.from({ length: 10 }, (_, i) => hook(i, `evt_v6_other_${i}`)),
  ]);
  const settled = await su.invoicePayment.count({ where: { invoiceId: inv2.id as string, status: 'captured' } });
  const invoice2 = await su.invoice.findUniqueOrThrow({ where: { id: inv2.id as string } });
  record(
    'A replayed webhook (20 copies + 10 other events, both replicas) → applied once',
    settled === 1 &&
      invoice2.status === 'paid' &&
      hooks.filter((l) => l.outcome === 'captured').length === 1 &&
      no5xx(hooks),
    `${settled} captured, invoice ${invoice2.status}; outcomes: ${Object.entries(
      hooks.reduce<Record<string, number>>((m, l) => ((m[l.outcome] = (m[l.outcome] ?? 0) + 1), m), {}),
    )
      .map(([k, n]) => `${n}× ${k}`)
      .join(', ')}`,
  );

  // ── 5. double prescription submit ─────────────────────────────────────────
  await su.patient.update({
    where: { id: A.ids.patient },
    data: {
      allergyStatus: 'NO_KNOWN_ALLERGIES',
      allergyStatusRecordedAt: new Date(),
      allergyStatusRecordedBy: A.users.doctor.userId,
      healthInfo: {},
    },
  });
  await su.patientAllergy.updateMany({
    where: { patientId: A.ids.patient, active: true },
    data: { active: false, inactivatedBy: 'v6', inactivatedAt: new Date(), inactivatedReason: 'V6 precondition' },
  });
  const appt = await su.appointment.create({
    data: {
      patientId: A.ids.patient as string,
      doctorId: A.ids.doctor as string,
      hospitalId: A.hospitalId,
      startsAt: new Date(Date.now() - 7_200_000),
      endsAt: new Date(Date.now() - 5_400_000),
      status: 'completed',
    },
  });
  await grantConsent(su as never, {
    patientId: A.ids.patient as string,
    granteeUserId: A.users.doctor.userId,
    sourceAppointmentId: appt.id,
    actorUserId: A.ids.patientUser as string,
  });
  const rxBody = {
    patientId: patientRow.uniquePatientId,
    appointmentId: appt.id,
    medicines: [{ name: 'Paracetamol 500 mg', dose: '1 tab', frequency: 'TDS', duration: '3 days' }],
  };
  const rxKey = randomUUID();
  const rx = fire('prescription', [
    ...Array.from({ length: 5 }, (_, i) => as(A.users.doctor, i, 'POST', '/api/v1/prescriptions', rxBody, rxKey)),
    ...Array.from({ length: 5 }, (_, i) => as(A.users.doctor, i, 'POST', '/api/v1/prescriptions', rxBody)),
  ]);
  const rxCount = await su.prescription.count({ where: { appointmentId: appt.id } });
  record(
    'A double prescription submit (10 at once, both replicas) → 1 row',
    rxCount === 1 && rx.filter((l) => l.status === 201 && !l.replayed).length === 1 && no5xx(rx),
    `${rxCount} prescription in the database; responses: ${tally(rx)}`,
  );
} finally {
  rmSync(work, { recursive: true, force: true });
  await su.$disconnect();
}

const day = new Date().toISOString().slice(0, 10);
const head = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
const out = join(root, 'docs', 'validation', 'reports', 'raw');
mkdirSync(out, { recursive: true });
writeFileSync(
  join(out, `v6-contention-${day}.json`),
  `${JSON.stringify({ head, replicas: apis, results }, null, 2)}\n`,
);
writeFileSync(
  join(out, `v6-contention-${day}.md`),
  [
    `# V6 data integrity under concurrency — ${day} (generated by backend/scripts/v6-contention.mts at ${head})`,
    '',
    `compose.test.yml stack, ${apis.length} API replicas (${apis.join(', ')}); k6 (load/fire-together.mjs) sends each scenario's requests at the same moment, alternating replicas. The database decides.`,
    '',
    '| Check | Result | Detail |',
    '|---|---|---|',
    ...results.map((r) => `| ${r.check} | ${r.ok ? 'PASS' : 'FAIL'} | ${r.detail} |`),
    '',
  ].join('\n'),
);
const failed = results.filter((r) => !r.ok);
console.log(
  `\n${failed.length ? `${failed.length} FAILED` : 'ALL PASSED'} — docs/validation/reports/raw/v6-contention-${day}.md`,
);
process.exit(failed.length ? 1 : 0);
