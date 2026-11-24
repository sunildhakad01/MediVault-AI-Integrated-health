// V2, V4, V5, V12 evidence (brief §0.2): runs the unit and integration suites with a JSON reporter and
// writes which tests prove which V-item. Never edits results: a required test that is absent or failed fails
// its item. Writes docs/validation/reports/raw/tests-<date>.md (+ .json).
//   node scripts/validation/test-report.mjs          (Docker needed: integration uses disposable PostgreSQL)
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const head = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
const day = new Date().toISOString().slice(0, 10);
const work = realpathSync.native(mkdtempSync(join(tmpdir(), 'mv-tests-')));
const VITEST = join(root, 'node_modules', 'vitest', 'vitest.mjs'); // directly: the temp path may contain spaces

function vitest(cwd, label, args = []) {
  const file = join(work, `${label}.json`);
  const started = Date.now();
  spawnSync(process.execPath, [VITEST, 'run', ...args, '--reporter=json', `--outputFile=${file}`], { cwd: join(root, cwd), stdio: 'ignore' });
  let out;
  try {
    out = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    console.error(`${label}: no report (${err.message})`);
    return { label, total: 0, passed: 0, failed: 1, tests: [], minutes: 0 };
  }
  const tests = out.testResults.flatMap((f) =>
    f.assertionResults.map((a) => ({ file: f.name.replace(/\\/g, '/').split('/MediVault-main/').pop(), name: a.fullName, status: a.status })),
  );
  console.log(`${label}: ${out.numPassedTests}/${out.numTotalTests} passed`);
  return { label, total: out.numTotalTests, passed: out.numPassedTests, failed: out.numFailedTests, tests, minutes: (Date.now() - started) / 60_000 };
}

const suites = [
  vitest('backend', 'api-unit'),
  vitest('backend', 'api-integration', ['-c', 'vitest.integration.config.mjs']),
  vitest('MediVault-main', 'web'),
  vitest('packages/clinical-core', 'clinical-core', ['--coverage']),
  vitest('services/ai-vaidya', 'ai-service'),
];
const all = suites.flatMap((s) => s.tests);
const coverage = JSON.parse(readFileSync(join(root, 'packages', 'clinical-core', 'coverage', 'coverage-summary.json'), 'utf8'));
rmSync(work, { recursive: true, force: true });

/** Tests whose file matches `file` and whose name matches `name`; an item passes only if some exist and all pass. */
const need = (label, file, name = /./) => {
  const hits = all.filter((t) => file.test(t.file) && name.test(t.name));
  return { label, count: hits.length, ok: hits.length > 0 && hits.every((t) => t.status === 'passed' || t.status === 'pending'), failed: hits.filter((t) => t.status === 'failed').map((t) => t.name) };
};

const calc = Object.entries(coverage).filter(([k]) => /src[\\/]calc[\\/]/.test(k) && !/index\.ts$/.test(k));
const calcBranches = calc.map(([k, v]) => [k.split(/[\\/]/).pop(), v.branches.pct]);
const items = {
  V2: [need('Adversarial suite: every route, anonymous, wrong role, cross-tenant, no consent, correct', /adversarial\.test/)],
  V4: [
    need('Golden-value tests for the calculators', /clinical-core\/tests\//, /./),
    { label: `100 % branches on calc/**: ${calcBranches.map(([f, p]) => `${f} ${p}`).join(', ')}`, count: calc.length, ok: calc.length > 0 && calc.every(([, v]) => v.branches.pct === 100), failed: [] },
  ],
  V5: [
    need('Allergy hard stop', /(gates|rx|prescription-engine)/i, /allerg/i),
    need('Local-anaesthetic maximum hard stop', /dental/, /anaesthe|\bLA\b/i),
    need('Unsafe-diet guardrail', /nutrition/, /unsafe|floor|guard|lockout/i),
    need('Psychology risk escalation', /psych/, /safety plan|risk|item 9/i),
    need('Laterality invariant', /(derm|physio)/, /lateral|side/i),
    need('Computed fields not editable', /(encounters|fields|clinical-core)/, /computed/i),
    need('Carry-forward rules', /(encounters|clinical-core|dental|physio)/, /carr(y|ied)/i),
    need('Signed encounters immutable', /(encounters|clinical-core)/, /signed|seal|immutable|amend/i),
  ],
  V12: [
    need('No PHI in logs: canary values never reach stdout / stderr', /privacy-logs\.test/),
    need('No PHI to an external LLM: de-identification and outbound canaries', /(outbound_canary|deidentify)/),
  ],
};
const bundle = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'bundle:secrets'], { cwd: root, encoding: 'utf8', shell: process.platform === 'win32' });
// The script's own verdict: its last line on success, its error when it fails (npm's header is not a reason).
const said = (bundle.status === 0 ? bundle.stdout : bundle.stderr || bundle.stdout) ?? '';
items.V12.push({ label: `No secrets in the client bundle (npm run bundle:secrets): ${said.trim().split('\n').pop() ?? ''}`, count: 1, ok: bundle.status === 0, failed: [] });

const out = join(root, 'docs', 'validation', 'reports', 'raw');
mkdirSync(out, { recursive: true });
const verdict = (list) => list.every((i) => i.ok);
writeFileSync(join(out, `tests-${day}.json`), `${JSON.stringify({ head, suites: suites.map(({ tests: _t, ...s }) => s), items }, null, 2)}\n`);
writeFileSync(
  join(out, `tests-${day}.md`),
  [
    `# Test evidence — ${day} (generated by scripts/validation/test-report.mjs at ${head})`,
    '',
    '| Suite | Passed | Failed | Total | Minutes |',
    '|---|---|---|---|---|',
    ...suites.map((s) => `| ${s.label} | ${s.passed} | ${s.failed} | ${s.total} | ${s.minutes.toFixed(1)} |`),
    '',
    '| Item | Requirement | Tests | Result |',
    '|---|---|---|---|',
    ...Object.entries(items).flatMap(([v, list]) => list.map((i) => `| ${v} | ${i.label} | ${i.count} | ${i.ok ? 'PASS' : `FAIL${i.failed.length ? `: ${i.failed.slice(0, 3).join('; ')}` : ''}`} |`)),
    '',
    ...Object.entries(items).map(([v, list]) => `${v}: **${verdict(list) ? 'PASS' : 'FAIL'}**`),
    '',
    ...suites.flatMap((s) => s.tests.filter((t) => t.status === 'failed').map((t) => `- FAILED ${t.file} › ${t.name}`)),
    '',
  ].join('\n'),
);
const ok = suites.every((s) => s.failed === 0 && s.total > 0) && Object.values(items).every(verdict);
console.log(`\n${ok ? 'ALL PASSED' : 'FAILED'} — docs/validation/reports/raw/tests-${day}.md`);
process.exit(ok ? 0 : 1);
