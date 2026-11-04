// V3 security scans (brief §0.2): gitleaks (full history and the tree), npm audit against the documented
// exceptions, Semgrep on a clean export of HEAD. ZAP and Trivy need the running stack: they are in the
// Gate 12 report, which this one links. Writes docs/validation/reports/raw/v3-scans-<date>.md (+ .json).
//   node scripts/validation/v3-scans.mjs
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const GITLEAKS = 'zricethezav/gitleaks:v8.30.1@sha256:c00b6bd0aeb3071cbcb79009cb16a60dd9e0a7c60e2be9ab65d25e6bc8abbb7f';
const SEMGREP = 'semgrep/semgrep:1.180.0@sha256:529ee8a277ec8adc5b534d7c74eea0a47e9de21d62852b6ba7ac6ba9566845c3';
const head = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
const day = new Date().toISOString().slice(0, 10);
const results = [];
const record = (check, ok, detail) => {
  results.push({ check, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${check} — ${detail}`);
};

// A clean export of HEAD, as CI would check it out (no node_modules, no untracked files).
const work = realpathSync.native(mkdtempSync(join(tmpdir(), 'mv-v3-')));
const src = join(work, 'src');
const reports = join(work, 'reports');
mkdirSync(src);
mkdirSync(reports);
const archive = spawnSync('git', ['archive', '--format=tar', 'HEAD'], { cwd: root, maxBuffer: 2 ** 31 - 1 });
execFileSync('tar', ['-xf', '-', '-C', src.replace(/\\/g, '/').replace(/^([A-Za-z]):/, '/$1')], { input: archive.stdout, maxBuffer: 2 ** 31 - 1 });

const gitleaks = (args, report) => {
  spawnSync('docker', ['run', '--rm', ...args, '-v', `${reports}:/reports`, GITLEAKS, ...report, '--redact', '--no-banner', '--report-format', 'json'], { stdio: 'ignore', env: { ...process.env, MSYS_NO_PATHCONV: '1' } });
};
// History: the repository as it is.
gitleaks(['-v', `${root}:/repo`], ['git', '/repo', '--config', '/repo/.gitleaks.toml', '--report-path', '/reports/history.json']);
const history = JSON.parse(readFileSync(join(reports, 'history.json'), 'utf8'));
const tracked = new Set(execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' }).split('\n'));
const stillTracked = history.filter((f) => tracked.has(f.File));
const commits = [...new Set(history.map((f) => `${f.Commit.slice(0, 8)} (${f.Date.slice(0, 10)})`))];
record(
  'gitleaks: full history',
  history.length === 0,
  `${history.length} finding(s) in ${commits.length} commit(s): ${commits.join(', ') || 'none'}; ${stillTracked.length} in files still tracked. Removing them needs the human-run history purge after credential rotation (brief §4.1–4.2).`,
);
// The tree: what is in the repository now.
gitleaks(['-v', `${src}:/repo`], ['dir', '/repo', '--config', '/repo/.gitleaks.toml', '--report-path', '/reports/tree.json']);
const tree = JSON.parse(readFileSync(join(reports, 'tree.json'), 'utf8'));
record('gitleaks: tree at HEAD', tree.length === 0, `${tree.length} finding(s)${tree.length ? `: ${tree.map((f) => `${f.RuleID} ${f.File}`).join('; ')}` : ''}`);

// npm audit: every high / critical must be a dated exception that has not expired.
const audit = JSON.parse(spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['audit', '--json'], { cwd: root, encoding: 'utf8', shell: process.platform === 'win32', maxBuffer: 2 ** 28 }).stdout);
const osv = readFileSync(join(root, 'osv-scanner.toml'), 'utf8');
const ignored = new Map([...osv.matchAll(/id = "([^"]+)"\nignoreUntil = (\d{4}-\d{2}-\d{2})/g)].map((m) => [m[1], m[2]]));
const today = new Date().toISOString().slice(0, 10);
const unexcused = [];
for (const [name, v] of Object.entries(audit.vulnerabilities ?? {})) {
  if (v.severity !== 'high' && v.severity !== 'critical') continue;
  for (const via of v.via ?? []) {
    if (typeof via === 'string') continue; // reported on the package it comes through
    const id = via.url.split('/').pop();
    if (!ignored.has(id) || ignored.get(id) < today) unexcused.push(`${name} ${id}`);
  }
}
const m = audit.metadata.vulnerabilities;
record('npm audit: 0 high / critical beyond documented exceptions', unexcused.length === 0, `${m.critical} critical, ${m.high} high (packages), ${m.moderate} moderate; ${unexcused.length} not covered by [exceptions](../../exceptions.md)${unexcused.length ? `: ${unexcused.join('; ')}` : ''}`);

// Semgrep: the workflow's rules on the export.
spawnSync('docker', ['run', '--rm', '-v', `${src}:/src`, '-v', `${reports}:/reports`, '-w', '/src', SEMGREP, 'semgrep', 'scan', '--config', 'p/owasp-top-ten', '--config', 'p/nodejs', '--config', 'p/secrets', '--exclude', 'archive', '--exclude', 'docs', '--exclude', 'services/ai-vaidya/vector_store', '--severity', 'ERROR', '--metrics=off', '--json', '--output', '/reports/semgrep.json'], { stdio: 'ignore', env: { ...process.env, MSYS_NO_PATHCONV: '1' } });
const semgrep = JSON.parse(readFileSync(join(reports, 'semgrep.json'), 'utf8'));
record('Semgrep: 0 at ERROR', semgrep.results.length === 0, `${semgrep.results.length} finding(s) in ${semgrep.paths?.scanned?.length ?? '?'} files${semgrep.results.length ? `: ${semgrep.results.map((r) => `${r.check_id.split('.').pop()} ${r.path}:${r.start.line}`).join('; ')}` : ''}`);

rmSync(work, { recursive: true, force: true });

// The stack-level scans come from the newest Gate 12 run.
const raw = join(root, 'docs', 'validation', 'reports', 'raw');
const gate = readdirSync(raw).filter((f) => /^gate12-.*\.md$/.test(f)).sort().pop();
const gateLines = gate ? readFileSync(join(raw, gate), 'utf8').split('\n') : [];
for (const name of ['ZAP baseline', 'Trivy']) {
  const line = gateLines.find((l) => l.startsWith(`| ${name}`));
  if (line) {
    const [, check, result, detail] = line.split(' | ').length >= 3 ? ['', ...line.replace(/^\| /, '').replace(/ \|$/, '').split(' | ')] : [];
    results.push({ check: `${check} (${gate})`, ok: result === 'PASS', detail });
  } else results.push({ check: `${name} (no Gate 12 report)`, ok: false, detail: 'run scripts/observability/gate12.mjs' });
}

mkdirSync(raw, { recursive: true });
writeFileSync(join(raw, `v3-scans-${day}.json`), `${JSON.stringify({ head, results }, null, 2)}\n`);
writeFileSync(
  join(raw, `v3-scans-${day}.md`),
  [
    `# V3 security scans — ${day} (generated by scripts/validation/v3-scans.mjs at ${head})`,
    '',
    '| Check | Result | Detail |',
    '|---|---|---|',
    ...results.map((r) => `| ${r.check} | ${r.ok ? 'PASS' : 'FAIL'} | ${String(r.detail).replace(/\|/g, '\\|')} |`),
    '',
  ].join('\n'),
);
const failed = results.filter((r) => !r.ok);
console.log(`\n${failed.length ? `${failed.length} FAILED` : 'ALL PASSED'} — docs/validation/reports/raw/v3-scans-${day}.md`);
process.exit(failed.length ? 1 : 0);
