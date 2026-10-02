#!/usr/bin/env node
// Documentation guard (brief §10): line budgets, broken relative links, mentions
// of removed technology, unqualified compliance claims, stale generated files.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { root } from './lib/routes.mjs';
import { GENERATORS } from './gen.mjs';

const problems = [];
const read = (p) => readFileSync(join(root, p), 'utf8');
const walkMd = (dir, out = []) => {
  if (!existsSync(join(root, dir))) return out;
  for (const name of readdirSync(join(root, dir))) {
    const p = `${dir}/${name}`;
    if (statSync(join(root, p)).isDirectory()) walkMd(p, out);
    else if (name.endsWith('.md')) out.push(p);
  }
  return out;
};

// 1. Line budgets (files that do not exist yet are created in later phases).
const BUDGETS = [
  ['AGENTS.md', 120], ['CLAUDE.md', 3], ['README.md', 120], ['docs/STATUS.md', 150],
  ['docs/ARCHITECTURE.md', 200], ['docs/status/PROGRESS.md', 150], ['docs/audit/BASELINE.md', 200],
  ...walkMd('docs/modules').map((p) => [p, 120]), ...walkMd('docs/clinical').map((p) => [p, 150]),
  ...walkMd('docs/runbooks').map((p) => [p, 100]),
];
for (const [file, max] of BUDGETS) {
  if (!existsSync(join(root, file))) continue;
  const n = read(file).replace(/\n$/, '').split('\n').length;
  if (n > max) problems.push(`${file}: ${n} lines, budget ${max}`);
}

// 2. Relative links resolve (archive and the governing brief are frozen history).
const linked = ['README.md', 'AGENTS.md', 'CLAUDE.md', ...walkMd('docs').filter((p) => !/^docs\/(archive|agent)\//.test(p)), ...walkMd('scripts')];
for (const file of linked) {
  if (!existsSync(join(root, file))) continue;
  for (const m of read(file).matchAll(/\]\(([^)\s#]+)(#[^)]*)?\)/g)) {
    const target = m[1];
    if (/^(https?:|mailto:)/.test(target)) continue;
    if (!existsSync(join(root, dirname(file), target))) problems.push(`${file}: broken link → ${target}`);
  }
}

// 3 + 4. Descriptive docs must not present removed tech as current or claim compliance.
const DESCRIPTIVE = ['README.md', 'AGENTS.md', 'CLAUDE.md', 'docs/STATUS.md', 'docs/ARCHITECTURE.md', ...walkMd('docs/modules'), ...walkMd('docs/clinical')];
const REMOVED = /\b(IPFS|Pinata|Fabric|Sequelize|DISHA|HIPAA|devAuthStore)\b|localStorage token/i;
const HISTORICAL = /\b(retired|removed|never|reintroduce|deprecated|archive[d]?|deleted|superseded|no longer|stop(ped)?)\b/i;
for (const file of DESCRIPTIVE) {
  if (!existsSync(join(root, file))) continue;
  read(file).split('\n').forEach((line, i) => {
    if (REMOVED.test(line) && !HISTORICAL.test(line)) problems.push(`${file}:${i + 1}: mentions removed technology as current`);
    if (/\b(compliant|production[- ]ready|certified)\b/i.test(line) && !/\bnot (yet )?(certified|production[- ]ready|been assessed)|\bnot certified\b/i.test(line)) {
      problems.push(`${file}:${i + 1}: compliance / readiness claim without "not certified"`);
    }
  });
}

// 5. Generated files are current (the header line carries the SHA and is ignored).
const body = (s) => s.split('\n').slice(1).join('\n');
for (const [name, gen] of Object.entries(GENERATORS)) {
  const file = `docs/generated/${name}`;
  if (!existsSync(join(root, file))) {
    problems.push(`${file}: missing — run npm run docs:gen`);
    continue;
  }
  if (body(read(file)) !== body(gen().join('\n') + '\n')) problems.push(`${file}: out of date — run npm run docs:gen`);
}

if (problems.length) {
  console.error(`docs:check failed (${problems.length}):\n  ${problems.join('\n  ')}`);
  process.exit(1);
}
console.log(`docs:check passed (${BUDGETS.length} budgets, ${linked.length} files link-checked, ${DESCRIPTIVE.length} descriptive files)`);
