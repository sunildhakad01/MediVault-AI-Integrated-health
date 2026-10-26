// Gate 12 checks (brief Phase 12) against the compose test stack with the edge and the
// observability overlay. Stop the dev stack first (shared network name), then:
//   docker compose -p medivault-test -f compose.yml -f compose.test.yml -f compose.observability.yml \
//     up -d --build postgres pgbackrest seaweedfs valkey clamav mailpit api worker web caddy \
//     prometheus alertmanager grafana loki alloy tempo node-exporter postgres-exporter redis-exporter blackbox-exporter
//   node scripts/observability/gate12.mjs
// Checks: Grafana dashboards load with live data; a synthetic 5xx burst (the database stopped under
// load) produces an alert at Alertmanager and an e-mail; ZAP baseline through the edge has no
// Medium or High alert; Trivy finds no CRITICAL vulnerability in the application images.
// Writes docs/validation/reports/raw/gate12-<date>.md (+ .json); exits 1 if a check fails.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const env = Object.fromEntries(
  readFileSync(join(root, '.env'), 'utf8')
    .split(/\r?\n/)
    .filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
);
const PROJECT = 'medivault-test';
const EDGE = 'https://localhost:8443'; // by name: the edge's certificates are for localhost / caddy
const PROM = 'http://127.0.0.1:9090';
const AM = 'http://127.0.0.1:9093';
const GRAFANA = 'http://127.0.0.1:3001';
const MAILPIT = 'http://127.0.0.1:8026';
const ZAP = 'zaproxy/zap-stable:2.16.1@sha256:7840969c7c9fead565bf9734b12f49f6886db90b1d35b1f74d79710bbd081dab';
const TRIVY = 'aquasec/trivy:0.75.0@sha256:af6acf9a6b85dfe389a1941505c0ce9efef52a4719635e1a962f022a3d855daa';
const BURST_MINUTES = Number(process.env.BURST_MINUTES || 8);

process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'; // the lab edge uses Caddy's internal CA
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
const container = (service) =>
  docker('ps', '-q', '--filter', `label=com.docker.compose.project=${PROJECT}`, '--filter', `label=com.docker.compose.service=${service}`).split('\n')[0];
const results = [];
const record = (check, ok, detail) => {
  results.push({ check, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${check} — ${detail}`);
};
const getJson = async (url, opts = {}) => {
  const r = await fetch(url, opts);
  if (!r.ok) throw new Error(`${url} → ${r.status}`);
  return r.json();
};
const promQuery = async (q) => (await getJson(`${PROM}/api/v1/query?query=${encodeURIComponent(q)}`)).data.result;

async function waitFor(what, fn, ms = 300_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(5_000)) {
    try {
      if (await fn()) return true;
    } catch {
      // not yet
    }
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** Steady traffic through the edge: pages, a public API list (database), the health check. */
async function traffic(ms, rps = 10) {
  const paths = ['/', '/api/v1/doctors', '/api/v1/hospitals', '/health/live', '/login/'];
  const end = Date.now() + ms;
  let sent = 0;
  let errors5xx = 0;
  while (Date.now() < end) {
    await Promise.all(
      Array.from({ length: rps }, async (_, i) => {
        try {
          const r = await fetch(`${EDGE}${paths[(sent + i) % paths.length]}`, { signal: AbortSignal.timeout(10_000) });
          if (r.status >= 500) errors5xx++;
          await r.arrayBuffer();
        } catch {
          errors5xx++;
        }
      }),
    );
    sent += rps;
    await sleep(1_000);
  }
  return { sent, errors5xx };
}

// ── preconditions ────────────────────────────────────────────────────────────
if (docker('ps', '-q', '--filter', 'label=com.docker.compose.project=medivault'))
  throw new Error('The dev stack is running; it shares the network name. Stop it first.');
// The test database may predate the latest migrations (mv_monitor): migrate, enable the exporter's login.
execFileSync(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['prisma', 'migrate', 'deploy'], {
  cwd: join(root, 'backend'),
  env: { ...process.env, DATABASE_URL: `postgresql://medivault:${encodeURIComponent(env.POSTGRES_PASSWORD ?? '')}@127.0.0.1:5434/medivault` },
  stdio: 'pipe',
  shell: process.platform === 'win32',
});
execFileSync('docker', ['exec', '-i', container('postgres'), 'psql', '-q', '-v', 'ON_ERROR_STOP=1', '-U', 'medivault', '-d', 'medivault'], {
  input: `ALTER ROLE mv_monitor LOGIN PASSWORD '${(env.MV_MONITOR_PASSWORD ?? '').replace(/'/g, "''")}';\n`,
  stdio: ['pipe', 'ignore', 'inherit'],
});
docker('restart', container('postgres-exporter'));
await waitFor('the edge', async () => (await fetch(`${EDGE}/health/ready`)).ok);
await waitFor('Prometheus targets', async () => (await promQuery('up{job="api"}')).length >= 2);

// ── 1. dashboards load with live data ────────────────────────────────────────
console.log('Generating traffic for 3 minutes so the dashboards have data…');
await traffic(180_000);
await sleep(30_000); // one more scrape
const auth = { headers: { authorization: `Basic ${Buffer.from(`admin:${env.GRAFANA_ADMIN_PASSWORD}`).toString('base64')}` } };
const dashboards = {};
for (const uid of ['mv-engineering', 'mv-hospital-ops']) {
  const d = await getJson(`${GRAFANA}/api/dashboards/uid/${uid}`, auth);
  const panels = d.dashboard.panels.filter((p) => p.type !== 'row');
  const withData = [];
  const empty = [];
  for (const p of panels) {
    let has = false;
    for (const t of p.targets) {
      try {
        if ((await promQuery(t.expr)).length) has = true;
      } catch {
        // a query error counts as no data
      }
    }
    (has ? withData : empty).push(p.title);
  }
  dashboards[uid] = { panels: panels.length, withData, empty };
}
const ds = await getJson(`${GRAFANA}/api/datasources/uid/prometheus/health`, auth).catch((e) => ({ status: String(e) }));
const eng = dashboards['mv-engineering'];
const MUST = ['Requests per second by status class', 'p50 / p95 / p99 latency', 'Query latency p95 by operation', 'Database connections by role and state', 'Valkey memory', 'Jobs by queue and state', 'Oldest unsealed audit row', 'Disk used', 'ClamAV reachable', 'Newest backup age'];
const missing = MUST.filter((t) => !eng.withData.includes(t));
record(
  'Grafana dashboards load with live data',
  ds.status === 'OK' && missing.length === 0,
  `datasource ${ds.status}; engineering ${eng.withData.length}/${eng.panels} panels with data, hospital ops ${dashboards['mv-hospital-ops'].withData.length}/${dashboards['mv-hospital-ops'].panels}${missing.length ? `; missing: ${missing.join(', ')}` : ''}`,
);

// Alerts on the healthy stack before the burst: reported, not a check (a real condition of the
// lab machine, e.g. a full disk, is what the alert is for).
const quiet = (await getJson(`${PROM}/api/v1/alerts`)).data.alerts
  .filter((a) => a.state === 'firing' || a.state === 'pending')
  .map((a) => `${a.labels.alertname} (${a.state}${a.labels.mountpoint ? `, ${a.labels.mountpoint}` : ''}${a.labels.instance ? `, ${a.labels.instance}` : ''})`);

// ── 2. synthetic 5xx burst → alert ───────────────────────────────────────────
console.log(`Stopping the database under load for ${BURST_MINUTES} minutes…`);
const pg = container('postgres');
const burstStarted = new Date();
docker('stop', pg);
let burst;
let fired = false;
let mail = false;
try {
  const load = traffic(BURST_MINUTES * 60_000);
  const watch = (async () => {
    await waitFor(
      'a 5xx alert at Alertmanager',
      async () => (await getJson(`${AM}/api/v2/alerts`)).some((a) => ['ApiErrorRateHigh', 'EdgeErrorRateHigh'].includes(a.labels.alertname) && a.status.state === 'active'),
      BURST_MINUTES * 60_000 + 60_000,
    );
    fired = true;
    await waitFor(
      'the alert e-mail in Mailpit',
      async () => (await getJson(`${MAILPIT}/api/v1/search?query=${encodeURIComponent('subject:ErrorRateHigh')}`)).messages_count > 0,
      120_000,
    );
    mail = true;
  })().catch((e) => console.log(`  ${e.message}`));
  [burst] = await Promise.all([load, watch]);
} finally {
  docker('start', pg);
}
record(
  'A synthetic 5xx burst produces an alert',
  fired && mail,
  `database stopped at ${burstStarted.toISOString()} for ${BURST_MINUTES} min; ${burst.errors5xx} of ${burst.sent} requests 5xx; 5xx alert ${fired ? 'active at Alertmanager' : 'NOT fired'}; e-mail ${mail ? 'received (Mailpit)' : 'not received'}`,
);
await waitFor('the edge after the database is back', async () => (await fetch(`${EDGE}/health/ready`)).ok);

// ── 3. ZAP baseline through the edge ─────────────────────────────────────────
// The full path: Docker cannot mount a Windows 8.3 short path (C:\Users\ABCDEF~1\…).
const work = realpathSync.native(mkdtempSync(join(tmpdir(), 'mv-gate12-')));
const network = docker('inspect', '-f', '{{range $k, $v := .NetworkSettings.Networks}}{{$k}}{{end}}', container('caddy'));
spawnSync('docker', ['run', '--rm', '--network', network, '-v', `${work}:/zap/wrk`, ZAP, 'zap-baseline.py', '-t', 'https://caddy', '-J', 'zap.json', '-I'], { stdio: 'inherit' });
let zapAlerts = [];
try {
  const zap = JSON.parse(readFileSync(join(work, 'zap.json'), 'utf8'));
  zapAlerts = zap.site.flatMap((s) => s.alerts).map((a) => ({ name: a.name, risk: a.riskdesc, riskcode: Number(a.riskcode) }));
} catch (err) {
  zapAlerts = [{ name: `no ZAP report: ${err.message}`, risk: 'n/a', riskcode: 9 }];
}
const zapBad = zapAlerts.filter((a) => a.riskcode >= 2);
record(
  'ZAP baseline: 0 High / Medium',
  zapBad.length === 0,
  `${zapAlerts.length} alert type(s): ${zapAlerts.map((a) => `${a.risk.split(' ')[0]} ${a.name}`).join('; ') || 'none'}`,
);

// ── 4. Trivy: no CRITICAL in the application images ──────────────────────────
const images = ['api', 'web', 'caddy'].map((s) => docker('inspect', '-f', '{{.Config.Image}}', container(s)));
const trivy = [];
for (const img of images) {
  const r = spawnSync('docker', ['run', '--rm', '-v', '/var/run/docker.sock:/var/run/docker.sock', TRIVY, 'image', '--severity', 'CRITICAL', '--ignore-unfixed', '--format', 'json', '--quiet', img], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  let critical = null;
  try {
    critical = (JSON.parse(r.stdout).Results ?? []).reduce((n, x) => n + (x.Vulnerabilities?.length ?? 0), 0);
  } catch {
    critical = null;
  }
  trivy.push({ image: img, critical });
}
record(
  'Trivy: 0 CRITICAL (fixable) in the application images',
  trivy.every((t) => t.critical === 0),
  trivy.map((t) => `${t.image}: ${t.critical ?? 'scan failed'}`).join('; '),
);
rmSync(work, { recursive: true, force: true });

// ── report ───────────────────────────────────────────────────────────────────
const day = new Date().toISOString().slice(0, 10);
const head = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
const out = join(root, 'docs', 'validation', 'reports', 'raw');
mkdirSync(out, { recursive: true });
writeFileSync(join(out, `gate12-${day}.json`), `${JSON.stringify({ head, dashboards, quiet, burst, zapAlerts, trivy, results }, null, 2)}\n`);
writeFileSync(
  join(out, `gate12-${day}.md`),
  [
    `# Gate 12 checks — ${day} (generated by scripts/observability/gate12.mjs at ${head})`,
    '',
    `compose.test.yml stack (2 API replicas, 2 workers, the edge) with compose.observability.yml. Traffic through the edge (${EDGE}).`,
    '',
    '| Check | Result | Detail |',
    '|---|---|---|',
    ...results.map((r) => `| ${r.check} | ${r.ok ? 'PASS' : 'FAIL'} | ${r.detail} |`),
    '',
    '## Dashboard panels without data',
    '',
    ...Object.entries(dashboards).map(([uid, d]) => `- ${uid}: ${d.empty.join('; ') || 'none'}`),
    '',
    'Panels without data count events that did not happen during the run (e.g. break-glass, prescription gates, AI requests).',
    '',
    '## Alerts firing or pending on the healthy stack (before the burst)',
    '',
    ...(quiet.length ? [...new Set(quiet)].map((a) => `- ${a}`) : ['- none']),
    '',
    'Not checked here: "all workflows green on the branch" needs the branch on GitHub.',
    '',
  ].join('\n'),
);
const failed = results.filter((r) => !r.ok);
console.log(`\n${failed.length ? `${failed.length} FAILED` : 'ALL PASSED'} — docs/validation/reports/raw/gate12-${day}.md`);
process.exit(failed.length ? 1 : 0);
