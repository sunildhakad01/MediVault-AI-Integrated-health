// Gate 11 AI burst (brief Phase 11.14) against the compose.test.yml stack: 2 API replicas, the
// AI service with no provider key, every provider endpoint on the local stub. For each provider
// mode — healthy, slow (past the service deadline), models down (degraded), everything down —
// fresh synthetic patients ask at once (load/ai-burst.mjs under k6). Checks: no request over
// 20 s, no server error, every answer audited, the emergency path answers in every mode, and
// the service really talked to the stub. Stop the dev stack first (shared network name):
//
//   docker compose -f compose.yml -f compose.dev.yml --profile ai stop
//   export AI_SERVICE_VERIFY_KEY=<from services/ai-vaidya/.env>   # the API's public key
//   docker compose -p medivault-test -f compose.yml -f compose.test.yml up -d --build \
//     postgres valkey clamav mailpit api worker ai-vaidya llm-stub
//   node backend/scripts/gate11-burst.mts            # VUS=40 HOLD=60s by default
//
// Writes docs/validation/reports/raw/gate11-burst-<date>.md (+ .json); exits 1 if a check fails.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
const REPLICAS = ['http://127.0.0.1:3012', 'http://127.0.0.1:3013'];
const STUB = 'http://127.0.0.1:8090';
const K6 = 'grafana/k6:1.3.0@sha256:3ddc8b1a33a2c3d8edc6e99b6a762ae36cba08788463458f5e6a7703e14eb77d';
const VUS = Number(process.env.VUS || 40);
const HOLD = process.env.HOLD || '60s';
const MODES = ['ok', 'slow', 'llm_down', 'down'] as const;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
const results: Array<{ check: string; ok: boolean; detail: string }> = [];
const record = (check: string, ok: boolean, detail: string) => {
  results.push({ check, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${check} — ${detail}`);
};

async function waitReady(url: string, ms = 180_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(1_000)) {
    try {
      if ((await fetch(`${url}/health/ready`)).ok) return;
    } catch {
      // starting
    }
  }
  throw new Error(`${url} never became ready`);
}

// ── preconditions ────────────────────────────────────────────────────────────
const dev = docker('ps', '-q', '--filter', 'label=com.docker.compose.project=medivault');
if (dev) throw new Error('The dev stack is running; it shares the network name. Stop it first.');
const network = docker(
  'inspect',
  '-f',
  '{{range $k, $v := .NetworkSettings.Networks}}{{$k}}{{end}}',
  docker(
    'ps',
    '-q',
    '--filter',
    'label=com.docker.compose.project=medivault-test',
    '--filter',
    'label=com.docker.compose.service=api',
  ).split('\n')[0] ?? '',
);

console.log('Migrating the test database…');
execFileSync(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['prisma', 'migrate', 'deploy'], {
  cwd: backend,
  env: { ...process.env, DATABASE_URL: OWNER },
  stdio: 'pipe',
  shell: process.platform === 'win32',
});
await Promise.all(REPLICAS.map((r) => waitReady(r)));
const su = new PrismaClient({ datasourceUrl: OWNER });
const { sessionFor } = await import('../tests/integration/helpers/world.ts');

const work = mkdtempSync(join(tmpdir(), 'mv-gate11-')); // session tokens: deleted at the end
const runs: Array<Record<string, unknown>> = [];
try {
  for (const mode of MODES) {
    // Fresh patients per mode, so neither caches nor daily caps carry over between modes.
    const tag = randomBytes(3).toString('hex').toUpperCase();
    const sessions = [];
    for (let i = 0; i < VUS; i++) {
      const u = await su.user.create({
        data: {
          userId: `MV-B${tag}-${i}`,
          role: 'patient',
          email: `burst.${tag}.${i}@test.invalid`,
          pinHash: 'x'.repeat(60),
        },
      });
      await su.patient.create({ data: { userId: u.userId, fullName: `Burst Patient ${i}`, healthInfo: {} } });
      const s = await sessionFor(su as never, u.userId, 'patient', null);
      sessions.push({ cookie: s.cookie, csrf: s.csrf });
    }
    const userIds = sessions.map((_, i) => `MV-B${tag}-${i}`);
    writeFileSync(join(work, 'sessions.json'), JSON.stringify(sessions));
    await fetch(`${STUB}/__mode`, { method: 'POST', body: JSON.stringify({ mode }) });
    // A cold AI service per mode: nothing cached from the previous mode (query vectors, answers).
    const ai = docker(
      'ps',
      '-q',
      '--filter',
      'label=com.docker.compose.project=medivault-test',
      '--filter',
      'label=com.docker.compose.service=ai-vaidya',
    );
    docker('restart', ai);
    for (const end = Date.now() + 120_000; docker('inspect', '-f', '{{.State.Health.Status}}', ai) !== 'healthy';) {
      if (Date.now() > end) throw new Error('the AI service did not come back after a restart');
      await sleep(1_000);
    }

    console.log(`\n── mode ${mode}: ${VUS} patients, hold ${HOLD}`);
    const started = new Date();
    let k6Exit = 0;
    try {
      execFileSync(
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
          '-e',
          'API=http://api:3002',
          '-e',
          'SESSIONS=/data/sessions.json',
          '-e',
          `MODE=${mode}`,
          '-e',
          `VUS=${VUS}`,
          '-e',
          `HOLD=${HOLD}`,
          '--summary-export',
          `/data/summary-${mode}.json`,
          '/load/ai-burst.mjs',
        ],
        { stdio: 'inherit' },
      );
    } catch (err) {
      k6Exit = (err as { status?: number }).status ?? 1; // thresholds failed (reported below)
    }
    const wallS = Math.round((Date.now() - started.getTime()) / 1000);
    const summary = JSON.parse(readFileSync(join(work, `summary-${mode}.json`), 'utf8')).metrics;
    const stub = (await (await fetch(`${STUB}/__stats`)).json()) as { stats: Record<string, number> };
    const audit = await su.aiAudit.groupBy({
      by: ['decision'],
      where: { actorUserId: { in: userIds }, occurredAt: { gte: started } },
      _count: true,
    });
    const byDecision = Object.fromEntries(audit.map((a) => [a.decision, a._count]));
    const audited = audit.reduce((n, a) => n + a._count, 0);
    const count = (m: string) => Number(summary[m]?.count ?? 0);
    const d = summary['http_req_duration{kind:ai}'] ?? summary.http_req_duration;
    const run = {
      mode,
      wallS,
      k6Exit,
      requests: count('http_reqs'),
      answered: count('answered'),
      limited: count('limited'),
      serverErrors: count('server_errors'),
      checksPassed: summary.checks?.passes ?? null,
      checksFailed: summary.checks?.fails ?? null,
      ms: { p50: Math.round(d.med), p95: Math.round(d['p(95)']), max: Math.round(d.max) },
      audited,
      byDecision,
      stub: stub.stats,
    };
    runs.push(run);
    console.log(JSON.stringify(run));

    // A run far longer than its schedule means the machine was suspended: its timings are void.
    const scheduleS = 15 + Number.parseInt(HOLD, 10) + 5 + 25;
    record(
      `${mode}: ran on schedule (machine not suspended)`,
      wallS < scheduleS + 90,
      `${wallS} s for a ${scheduleS} s schedule`,
    );
    record(`${mode}: no request over 20 s`, run.ms.max < 20_000, `max ${run.ms.max} ms, p95 ${run.ms.p95} ms`);
    record(`${mode}: no server error`, run.serverErrors === 0, `${run.serverErrors} of ${run.requests}`);
    record(
      `${mode}: every check passed (k6 thresholds)`,
      k6Exit === 0 && run.checksFailed === 0,
      `${run.checksPassed} passed, ${run.checksFailed} failed`,
    );
    // Rate-limit 429s never reach the AI module; every answer did, and each wrote ai_audit first.
    record(
      `${mode}: every answer audited`,
      audited >= run.answered && run.answered > 0,
      `${run.answered} answers, ${audited} ai_audit rows ${JSON.stringify(byDecision)}`,
    );
    record(
      `${mode}: the emergency path answers`,
      (byDecision.EMERGENCY ?? 0) > 0,
      `${byDecision.EMERGENCY ?? 0} EMERGENCY`,
    );
    if (mode === 'ok')
      record(
        'ok: the service used the stub, not a real provider',
        (stub.stats.gemini ?? 0) > 0,
        `stub calls ${JSON.stringify(stub.stats)}`,
      );
    if (mode === 'slow')
      record(
        'slow: the service deadline answered',
        (byDecision.ERROR ?? 0) > 0,
        `${byDecision.ERROR ?? 0} ERROR (deadline)`,
      );
    if (mode === 'llm_down')
      record(
        'llm_down: degraded answers, not failures',
        (byDecision.DEGRADED ?? 0) > 0,
        `${byDecision.DEGRADED ?? 0} DEGRADED, ${byDecision.ERROR ?? 0} ERROR`,
      );
  }
} finally {
  rmSync(work, { recursive: true, force: true });
  await fetch(`${STUB}/__mode`, { method: 'POST', body: JSON.stringify({ mode: 'ok' }) }).catch(() => undefined);
  await su.$disconnect();
}

// ── report ───────────────────────────────────────────────────────────────────
const day = new Date().toISOString().slice(0, 10);
const outDir = join(root, 'docs', 'validation', 'reports', 'raw');
mkdirSync(outDir, { recursive: true });
const failed = results.filter((r) => !r.ok);
const head = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
writeFileSync(
  join(outDir, `gate11-burst-${day}.json`),
  `${JSON.stringify({ head, vus: VUS, hold: HOLD, runs, results }, null, 2)}\n`,
);
writeFileSync(
  join(outDir, `gate11-burst-${day}.md`),
  [
    `# Gate 11 AI burst — ${day} (generated by backend/scripts/gate11-burst.mts at ${head})`,
    '',
    `compose.test.yml stack: 2 API replicas, AI service without provider keys, providers stubbed (load/llm-stub.mjs). ${VUS} synthetic patients per mode (fresh each mode), ramp 15 s, hold ${HOLD}, k6 ${K6.split('@')[0]}.`,
    '',
    '| Mode | Requests | Answered | 429 | 5xx | p50 ms | p95 ms | max ms | ai_audit rows by decision | Stub calls |',
    '|---|---|---|---|---|---|---|---|---|---|',
    ...runs.map((r) => {
      const ms = r.ms as { p50: number; p95: number; max: number };
      return `| ${r.mode} | ${r.requests} | ${r.answered} | ${r.limited} | ${r.serverErrors} | ${ms.p50} | ${ms.p95} | ${ms.max} | ${JSON.stringify(r.byDecision)} | ${JSON.stringify(r.stub)} |`;
    }),
    '',
    '| Check | Result | Detail |',
    '|---|---|---|',
    ...results.map((r) => `| ${r.check} | ${r.ok ? 'PASS' : 'FAIL'} | ${r.detail} |`),
    '',
    failed.length ? `**${failed.length} check(s) failed.**` : '**All checks passed.**',
    '',
  ].join('\n'),
);
console.log(
  `\n${failed.length ? `${failed.length} FAILED` : 'ALL PASSED'} — report in docs/validation/reports/raw/gate11-burst-${day}.md`,
);
process.exit(failed.length ? 1 : 0);
