// docs/validation/TRL4_EVIDENCE.md (brief §0.2): one row per V-item, from the newest generated report of
// each. Nothing here is typed by hand: an item without a report, or whose report says FAIL, is ❌.
//   node scripts/validation/evidence.mjs
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const reports = join(root, 'docs', 'validation', 'reports');
const raw = join(reports, 'raw');

/** The newest file in `dir` matching prefix-<date>.ext. */
function newest(dir, prefix, ext) {
  if (!existsSync(dir)) return null;
  const re = new RegExp(`^${prefix}-(\\d{4}-\\d{2}-\\d{2})\\.${ext}$`);
  const hit = readdirSync(dir).filter((f) => re.test(f)).sort().pop();
  return hit ? { file: hit, date: hit.match(re)[1] } : null;
}
const json = (prefix) => {
  const n = newest(raw, prefix, 'json');
  return n ? { ...n, data: JSON.parse(readFileSync(join(raw, n.file), 'utf8')), link: `reports/raw/${prefix}-${n.date}.md` } : null;
};
const row = (id, dimension, status, link, date, sha, note = '') => ({ id, dimension, status, link, date, sha, note });
const none = (id, dimension, how) => row(id, dimension, '❌', null, '—', '—', `no report yet: ${how}`);

const allOk = (d) => d.results.every((r) => r.ok);
const firstFails = (d) => d.results.filter((r) => !r.ok).map((r) => r.check).join('; ');

const e2e = json('e2e');
const tests = json('tests');
const item = (id, dimension) => {
  if (!tests) return none(id, dimension, 'node scripts/validation/test-report.mjs');
  const list = tests.data.items[id];
  const ok = list.every((i) => i.ok);
  return row(id, dimension, ok ? '✅' : '❌', tests.link, tests.date, tests.data.head, ok ? list.map((i) => `${i.count} tests`).join(', ').slice(0, 0) : `failing: ${list.filter((i) => !i.ok).map((i) => i.label).join('; ')}`);
};
const results = (id, dimension, prefix, how) => {
  const r = json(prefix);
  if (!r) return none(id, dimension, how);
  return row(id, dimension, allOk(r.data) ? '✅' : '❌', r.link, r.date, r.data.head, allOk(r.data) ? '' : `failing: ${firstFails(r.data)}`);
};

const rows = [];
rows.push(e2e ? row('V1', 'Functional', e2e.data.v1 ? '✅' : '❌', `reports/e2e-${e2e.date}.html`, e2e.date, e2e.data.head, e2e.data.v1 ? `${e2e.data.passed} passed; [journeys](${e2e.link})` : `[journeys](${e2e.link}): ${e2e.data.failed} failed`) : none('V1', 'Functional', 'npm run test:e2e; node scripts/validation/e2e-report.mjs'));
rows.push(item('V2', 'Security — access control'));
rows.push(results('V3', 'Security — scanning', 'v3-scans', 'node scripts/validation/v3-scans.mjs'));
rows.push(item('V4', 'Clinical computation'));
rows.push(item('V5', 'Clinical safety'));
rows.push(results('V6', 'Data integrity & concurrency', 'v6-contention', 'node backend/scripts/v6-contention.mts'));
const v7 = json('v7-opd-surge');
if (!v7) rows.push(none('V7', 'Performance', 'node backend/scripts/v7-opd-surge.mts'));
else {
  const ok = allOk(v7.data);
  const full = v7.data.scale >= 1;
  const stable = json('v7-opd-surge-stable');
  const level = stable ? `; highest stable level [${stable.data.vus} VUs](${stable.link}): ${allOk(stable.data) ? 'all targets met' : `failing: ${firstFails(stable.data)}`}` : '';
  const soak = json('v7-soak');
  const soaked = soak ? `; [soak](${soak.link}) ${soak.data.vus} VUs for ${soak.data.hold}: ${allOk(soak.data) ? 'all targets met' : `failing: ${firstFails(soak.data)}`}` : '; soak not run';
  rows.push(row('V7', 'Performance', ok && full ? '✅' : '❌', v7.link, v7.date, v7.data.head, `${v7.data.vus} VUs, hold ${v7.data.hold}${ok ? '' : `; failing: ${firstFails(v7.data)}`}${level}${soaked}`));
}
rows.push(results('V8', 'Resilience', 'v8-drills', 'node backend/scripts/v8-drills.mts'));
const drill = newest(reports, 'restore-drill', 'md');
if (!drill) rows.push(none('V9', 'Recovery', 'npm run restore-drill'));
else {
  const text = readFileSync(join(reports, drill.file), 'utf8');
  const pass = /^# Restore drill .*PASS/m.test(text);
  const sha = text.match(/at ([0-9a-f]{7,})/)?.[1] ?? '—';
  rows.push(row('V9', 'Recovery', pass ? '✅' : '❌', `reports/${drill.file}`, drill.date, sha, text.match(/\*\*\d+ s\*\*/)?.[0] ? `RTO ${text.match(/\*\*(\d+ s)\*\*/)[1]}` : ''));
}
const v10 = newest(raw, 'v10-audit', 'md');
if (!v10) rows.push(none('V10', 'Audit', 'node backend/scripts/v10-audit.mts'));
else {
  const text = readFileSync(join(raw, v10.file), 'utf8');
  const tamper = tests?.data.items.V2 ? 'tamper detection: adversarial suite' : '';
  rows.push(row('V10', 'Audit', /\*\*Result: PASS\.\*\*/.test(text) ? '✅' : '❌', `reports/raw/${v10.file}`, v10.date, text.match(/at ([0-9a-f]{7,})\)/)?.[1] ?? '—', tamper));
}
rows.push(e2e ? row('V11', 'Accessibility', e2e.data.v11 ? '✅' : '❌', e2e.link, e2e.date, e2e.data.head, e2e.data.v11 ? '' : 'axe crawl or keyboard journey failed') : none('V11', 'Accessibility', 'npm run test:e2e; node scripts/validation/e2e-report.mjs'));
rows.push(item('V12', 'Privacy'));
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const docs = spawnSync(npm, ['run', 'docs:check'], { cwd: root, encoding: 'utf8', shell: process.platform === 'win32' });
const head = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
const today = new Date().toISOString().slice(0, 10);
rows.push(row('V13', 'Documentation', docs.status === 0 ? '✅' : '❌', '../../scripts/docs/check.mjs', today, head, (docs.status === 0 ? docs.stdout : docs.stderr).trim().split('\n').pop().slice(0, 160)));

const met = rows.filter((r) => r.status === '✅').length;
const out = [
  '# TRL-4 evidence index',
  '',
  `Generated by \`scripts/validation/evidence.mjs\` on ${today} at ${head}, from the newest report of each kind. An item without a report, or whose report records a failure, is ❌; nothing here is typed by hand. **${met} of ${rows.length} met.** MediVault is not certified and this is not a claim of production readiness: TRL 4 means validated in a laboratory environment on synthetic data (brief §0).`,
  '',
  '| # | Dimension | Status | Report | Date | Commit | Note |',
  '|---|---|---|---|---|---|---|',
  ...rows.map((r) => `| ${r.id} | ${r.dimension} | ${r.status} | ${r.link ? `[report](${r.link})` : '—'} | ${r.date} | ${r.sha} | ${r.note} |`),
  '',
];
writeFileSync(join(root, 'docs', 'validation', 'TRL4_EVIDENCE.md'), out.join('\n'));
console.log(`${met} of ${rows.length} met — docs/validation/TRL4_EVIDENCE.md`);
for (const r of rows) console.log(`${r.status} ${r.id} ${r.dimension} ${r.note}`);
