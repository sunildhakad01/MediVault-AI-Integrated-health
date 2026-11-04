// V8 resilience (brief §0.2 V8, §6 Phase 13): dependency-kill drills under load on the compose test
// stack, through the edge (https://localhost:8443). Steady traffic from patient, nurse and doctor
// sessions runs throughout; each drill stops one dependency (Valkey, ClamAV, the LLM provider, one
// API replica), holds it down, starts it again and waits for recovery. Throughout, a revoked
// session must be refused (no fail-open authentication), an upload while the scanner is down must
// be refused, and the AI must answer degraded or "unavailable", never with a server error.
// Stop the dev stack first, then with the test stack and the edge up:
//   node backend/scripts/v8-drills.mts
// Writes docs/validation/reports/raw/v8-drills-<date>.md (+ .json); exits 1 if a check fails.
import { execFileSync } from 'node:child_process';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { PrismaClient } from '@prisma/client';

const backend = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const root = resolve(backend, '..');
const rootEnv = dotenv.parse(readFileSync(join(root, '.env')));
const backendEnv = dotenv.parse(readFileSync(join(backend, '.env')));
const aiEnv = dotenv.parse(readFileSync(join(root, 'services', 'ai-vaidya', '.env')));
process.env.MV_KEK = backendEnv.MV_KEK; // sessions and CSRF tokens are minted with the stack's KEK
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'; // the lab edge's certificate is from Caddy's internal CA
delete process.env.REDIS_URL;
const OWNER = `postgresql://medivault:${encodeURIComponent(rootEnv.POSTGRES_PASSWORD ?? '')}@127.0.0.1:5434/medivault`;
const PROJECT = 'medivault-test';
const EDGE = 'https://localhost:8443';
const DOWN_S = Number(process.env.DOWN_SECONDS || 90);
const COMPOSE = ['compose', '-p', PROJECT, '-f', 'compose.yml', '-f', 'compose.test.yml', '-f', 'compose.observability.yml'];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8', cwd: root, env: { ...process.env, AI_SERVICE_VERIFY_KEY: aiEnv.AI_SERVICE_VERIFY_KEY } }).trim();
const container = (service: string, i = 1) => `${PROJECT}-${service}-${i}`;
if (docker('ps', '-q', '--filter', 'label=com.docker.compose.project=medivault'))
  throw new Error('The dev stack is running; it shares the network name. Stop it first.');
// The AI path needs the service and the provider stub (no real provider from a test stack).
docker(...COMPOSE, 'up', '-d', 'llm-stub', 'ai-vaidya');

execFileSync(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['prisma', 'migrate', 'deploy'], {
  cwd: backend,
  env: { ...process.env, DATABASE_URL: OWNER },
  stdio: 'pipe',
  shell: process.platform === 'win32',
});
const su = new PrismaClient({ datasourceUrl: OWNER });
const { buildTenant, sessionFor } = await import('../tests/integration/helpers/world.ts');
const { grantConsent } = await import('../src/platform/consent/grants.ts');
const { revokeSession } = await import('../src/platform/auth/sessions.ts');
type Session = Awaited<ReturnType<typeof sessionFor>>;
const A = await buildTenant(su as never, `V8${Date.now().toString(36).slice(-4).toUpperCase()}`);
await grantConsent(su as never, { patientId: A.ids.patient as string, granteeHospitalId: A.hospitalId, actorUserId: A.ids.patientUser as string });
// A second patient only for the upload probes: the upload tier allows 20 per 10 minutes per account.
const U = await buildTenant(su as never, `V8U${Date.now().toString(36).slice(-4).toUpperCase()}`);
// A session that was valid and then revoked: it must be refused whatever is down.
const revoked = await sessionFor(su as never, A.users.patient.userId, 'patient' as never, null);
await revokeSession(su as never, revoked.session as never, 'v8_probe');

interface Hit { t: number; who: string; status: number; ms: number; code: string }
const hits: Hit[] = [];
async function send(s: Session, who: string, method: string, path: string, body?: string | FormData, json = true): Promise<Hit> {
  const started = Date.now();
  let status = 0;
  let code = '';
  try {
    const r = await fetch(`${EDGE}${path}`, {
      method,
      headers: { Cookie: s.cookie, 'X-CSRF-Token': s.csrf, ...(json && body !== undefined && { 'content-type': 'application/json' }), ...(method !== 'GET' && { 'Idempotency-Key': crypto.randomUUID() }) },
      ...(body !== undefined && { body }),
      signal: AbortSignal.timeout(30_000),
    });
    status = r.status;
    const j = (await r.json().catch(() => null)) as { error?: { code?: string }; data?: { degraded?: boolean; response?: string } } | null;
    code = j?.error?.code ?? (j?.data?.degraded ? 'DEGRADED' : /temporarily unavailable|having a little trouble|took too long/i.test(j?.data?.response ?? '') ? 'UNAVAILABLE_MESSAGE' : '');
  } catch (err) {
    code = (err as Error).name;
  }
  const h = { t: started, who, status, ms: Date.now() - started, code };
  hits.push(h);
  return h;
}

// Routine traffic: six loops, ~9 requests a second in all, under the per-account limit (300 a
// minute) and the edge's per-address limit (20 a second), so a 429 here would be a finding.
let running = true;
const routine: Array<[Session, string, string]> = [
  [A.users.patient, 'patient', '/api/v1/appointments/mine'],
  [A.users.patient, 'patient', '/api/v1/records/?limit=20'],
  [A.users.nurse, 'nurse', `/api/v1/patients/${A.ids.patient}/banner/`],
  [A.users.nurse, 'nurse', `/api/v1/vitals/patients/${A.ids.patient}`],
  [A.users.doctor, 'doctor', '/api/v1/encounters/mine'],
  [A.users.doctor, 'doctor', `/api/v1/appointments/doctor/${A.ids.doctor}`],
];
const loops = routine.map(async ([s, who, path]) => {
  while (running) {
    await send(s, who, 'GET', path);
    await sleep(600);
  }
});
// Probes: the revoked session and an AI question every 5 s (each question different: an answer from
// the cache would not reach the provider); an upload every 15 s around the ClamAV drill only.
const probes: Array<{ t: number; kind: string; status: number; code: string }> = [];
let uploads = false;
let probeNo = 0;
const probeLoop = (async () => {
  let lastUpload = 0;
  while (running) {
    probeNo += 1;
    const r = await send(revoked, 'probe', 'GET', '/api/v1/appointments/mine');
    probes.push({ t: r.t, kind: 'revoked-session', status: r.status, code: r.code });
    if (uploads && Date.now() - lastUpload >= 15_000) {
      lastUpload = Date.now();
      const form = new FormData();
      form.append('file', new Blob([Buffer.from(`%PDF-1.4\n% V8 synthetic ${probeNo}\n%%EOF\n`)], { type: 'application/pdf' }), 'v8.pdf');
      form.append('title', 'V8 drill upload');
      const u = await send(U.users.patient, 'probe', 'POST', '/api/v1/records', form, false);
      probes.push({ t: u.t, kind: 'upload', status: u.status, code: u.code });
    }
    const ai = await send(A.users.patient, 'probe', 'POST', '/api/v1/ai/query', JSON.stringify({ query: `What is a normal resting heart rate for an adult? Reference ${Date.now()}.` }));
    probes.push({ t: ai.t, kind: 'ai', status: ai.status, code: ai.code });
    await sleep(5_000);
  }
})();

async function ready(): Promise<Record<string, string> | null> {
  const r = await fetch(`${EDGE}/health/ready`).catch(() => null);
  return r ? (((await r.json().catch(() => ({}))) as { checks?: Record<string, string> }).checks ?? null) : null;
}

interface Drill { name: string; stop: () => void; start: () => void; healthy: () => Promise<boolean>; phases?: Record<string, [number, number]>; readyWhileDown?: Array<Record<string, string> | null> }
const drills: Drill[] = [
  {
    name: 'Valkey (sessions cache, rate limits, job queues)',
    stop: () => docker('stop', container('valkey')),
    start: () => docker('start', container('valkey')),
    healthy: async () => (await ready())?.valkey === 'up',
  },
  {
    name: 'ClamAV (upload scanning)',
    stop: () => docker('stop', container('clamav')),
    start: () => docker('start', container('clamav')),
    healthy: async () => (await ready())?.clamav === 'up',
  },
  {
    name: 'LLM provider (stub for every provider)',
    stop: () => docker('stop', container('llm-stub')),
    start: () => docker('start', container('llm-stub')),
    healthy: async () => {
      const r = await fetch('http://127.0.0.1:8090/health').catch(() => null);
      return !!r?.ok;
    },
  },
  {
    name: 'One API replica (api-2)',
    stop: () => docker('stop', container('api', 2)),
    start: () => docker('start', container('api', 2)),
    healthy: async () => {
      const r = await fetch('http://127.0.0.1:3013/health/ready').catch(() => null);
      return !!r?.ok;
    },
  },
];

await sleep(20_000); // traffic settles
for (const d of drills) {
  console.log(`Drill: ${d.name}`);
  uploads = d.name.startsWith('ClamAV');
  const b0 = Date.now();
  await sleep(45_000);
  const k0 = Date.now();
  d.stop();
  const stopped = Date.now(); // docker stop can take 10 s: the dependency is gone only now
  d.readyWhileDown = [];
  for (let i = 0; i < 3; i++) {
    await sleep((DOWN_S * 1000) / 3 - 1_000);
    d.readyWhileDown.push(await ready());
  }
  const k1 = Date.now();
  d.start();
  const deadline = Date.now() + 180_000;
  while (!(await d.healthy()) && Date.now() < deadline) await sleep(2_000);
  const r0 = Date.now();
  await sleep(60_000);
  uploads = false;
  d.phases = { baseline: [b0, k0], down: [k0, k1], gone: [stopped, k1], restarting: [k1, r0], recovered: [r0, Date.now()] };
  console.log(`  back after ${((r0 - k1) / 1000).toFixed(0)} s`);
}
running = false;
await Promise.all([...loops, probeLoop]);

// ── results ──────────────────────────────────────────────────────────────────
const within = <T extends { t: number }>(xs: T[], [a, b]: [number, number]) => xs.filter((x) => x.t >= a && x.t < b);
const stats = (hs: Hit[]) => {
  const ms = hs.map((h) => h.ms).sort((a, b) => a - b);
  const e5 = hs.filter((h) => h.status >= 500 || h.status === 0).length;
  return { n: hs.length, e5, rate: hs.length ? e5 / hs.length : 0, p95: ms[Math.floor(ms.length * 0.95)] ?? 0, statuses: tally(hs.map((h) => `${h.status}${h.code ? ` ${h.code}` : ''}`)) };
};
const tally = (xs: string[]) => Object.entries(xs.reduce<Record<string, number>>((m, x) => ((m[x] = (m[x] ?? 0) + 1), m), {})).map(([k, v]) => `${v}× ${k}`).join(', ');
const results: Array<{ check: string; ok: boolean; detail: string }> = [];
const record = (check: string, ok: boolean, detail: string) => {
  results.push({ check, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${check} — ${detail}`);
};
const routineHits = hits.filter((h) => h.who !== 'probe');
for (const d of drills) {
  const p = d.phases as Record<string, [number, number]>;
  const down = stats(within(routineHits, p.down as [number, number]));
  const rec = stats(within(routineHits, p.recovered as [number, number]));
  const replica = d.name.startsWith('One API replica');
  // A killed replica drops the requests it holds; anything else must not surface as 5xx.
  const limit = replica ? 0.05 : 0.01;
  record(`${d.name}: no 5xx storm while down`, down.rate <= limit, `${down.e5} of ${down.n} routine requests 5xx (${(down.rate * 100).toFixed(2)} %, limit ${limit * 100} %), p95 ${down.p95} ms; ${down.statuses}`);
  record(`${d.name}: recovered`, rec.e5 === 0 && rec.n > 0, `${rec.n} requests after recovery, ${rec.e5} 5xx, p95 ${rec.p95} ms; back after ${(((p.recovered as [number, number])[0] - (p.restarting as [number, number])[0]) / 1000).toFixed(0)} s`);
  const pr = within(probes, [(p.down as [number, number])[0], (p.restarting as [number, number])[1]]);
  const rev = pr.filter((x) => x.kind === 'revoked-session');
  // Fail-open would be a success; a 503 from the edge while a dependency is away lets nothing in.
  record(`${d.name}: a revoked session is never let in`, rev.some((x) => x.status === 401) && rev.every((x) => x.status === 401 || x.status === 503), tally(rev.map((x) => `${x.status} ${x.code}`)));
  if (d.name.startsWith('Valkey')) {
    // N-69: an unreachable Valkey must not make other hosts unresolvable (libuv's DNS thread pool).
    const samples = d.readyWhileDown ?? [];
    record('Valkey down: other dependencies stay reachable', samples.length > 0 && samples.every((r) => r?.valkey === 'down' && r?.clamav === 'up'), samples.map((r) => JSON.stringify(r)).join(' → '));
  }
  if (d.name.startsWith('ClamAV')) {
    // The probe must work when the scanner is up, or a refusal below proves nothing.
    const allUploads = probes.filter((x) => x.kind === 'upload');
    const before = within(allUploads, p.baseline as [number, number]);
    const up = within(allUploads, p.down as [number, number]);
    const after = within(allUploads, p.recovered as [number, number]);
    record(
      'ClamAV down: uploads are refused, never stored unscanned; accepted again after',
      before.some((x) => x.status === 201) && up.length > 0 && up.every((x) => x.status === 503) && after.some((x) => x.status === 201),
      `before: ${tally(before.map((x) => `${x.status} ${x.code}`))}; down: ${tally(up.map((x) => `${x.status} ${x.code}`))}; after: ${tally(after.map((x) => `${x.status} ${x.code}`))}`,
    );
  }
  if (d.name.startsWith('LLM')) {
    // Each question is new, so it reaches the service; with every provider gone it cannot be a normal
    // answer, and the audit must agree that no provider answered. A 200 saying so is the designed reply.
    // A question takes up to 18 s: one started that close to the restart may rightly be answered by the
    // provider coming back, so the window ends 20 s early.
    const window: [number, number] = [(p.gone as [number, number])[0], (p.gone as [number, number])[1] - 20_000];
    const ai = within(probes.filter((x) => x.kind === 'ai'), window);
    const honest = ai.filter((x) => x.status === 503 || (x.status === 200 && (x.code === 'DEGRADED' || x.code === 'UNAVAILABLE_MESSAGE')));
    const audit = await su.aiAudit.findMany({ where: { actorUserId: A.users.patient.userId, occurredAt: { gte: new Date(window[0]), lt: new Date(window[1]) } }, select: { decision: true, providers: true, latencyMs: true } });
    const answered = audit.filter((x) => x.providers.length > 0);
    record(
      'LLM down: AI says it is unavailable or degraded, no server error, no provider in the audit',
      ai.length > 0 && honest.length === ai.length && audit.length > 0 && answered.length === 0,
      `${tally(ai.map((x) => `${x.status} ${x.code || 'answered normally'}`))}; audit: ${tally(audit.map((x) => x.decision))}, slowest ${Math.max(...audit.map((x) => x.latencyMs ?? 0))} ms`,
    );
  }
}
await su.$disconnect();
const day = new Date().toISOString().slice(0, 10);
const head = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
const out = join(root, 'docs', 'validation', 'reports', 'raw');
mkdirSync(out, { recursive: true });
writeFileSync(join(out, `v8-drills-${day}.json`), `${JSON.stringify({ head, downSeconds: DOWN_S, drills: drills.map((d) => ({ name: d.name, phases: d.phases, readyWhileDown: d.readyWhileDown })), results, probes }, null, 2)}\n`);
writeFileSync(
  join(out, `v8-drills-${day}.md`),
  [
    `# V8 dependency-kill drills — ${day} (generated by backend/scripts/v8-drills.mts at ${head})`,
    '',
    `compose.test.yml stack through the edge (${EDGE}); steady routine traffic (patient, nurse, doctor reads, ~9 requests/s) and probes (a revoked session and a new AI question every 5 s, an upload every 15 s around the ClamAV drill). Each dependency is stopped for ${DOWN_S} s, started again, and watched for 60 s after it is healthy.`,
    '',
    '| Check | Result | Detail |',
    '|---|---|---|',
    ...results.map((r) => `| ${r.check} | ${r.ok ? 'PASS' : 'FAIL'} | ${r.detail} |`),
    '',
    '## Readiness while each dependency was down',
    '',
    ...drills.map((d) => `- ${d.name}: ${(d.readyWhileDown ?? []).map((r) => `\`${JSON.stringify(r)}\``).join(' → ')}`),
    '',
  ].join('\n'),
);
const failed = results.filter((r) => !r.ok);
console.log(`\n${failed.length ? `${failed.length} FAILED` : 'ALL PASSED'} — docs/validation/reports/raw/v8-drills-${day}.md`);
process.exit(failed.length ? 1 : 0);
