// Destructive-migration detector (brief Phase 12.7, ci.yml). A migration added since the base
// branch may not drop, truncate, delete, retype or rename data unless the file carries a
// `-- destructive-approved: <who, why>` line. SQL comments (the `-- rollback:` notes) are ignored.
//   node scripts/db/destructive-check.mjs [base-ref]     (default origin/main)
// Exit 0 = clean, 1 = an unapproved destructive statement (listed), 2 = could not run.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const base = process.argv[2] || process.env.MIGRATION_BASE_REF || 'origin/main';
const DIR = 'backend/prisma/migrations';
const RULES = [
  [/\bDROP\s+(TABLE|SCHEMA|DATABASE|MATERIALIZED\s+VIEW)\b/i, 'drops a table / schema'],
  [/\bDROP\s+COLUMN\b/i, 'drops a column'],
  // A statement, not `BEFORE TRUNCATE` in a trigger definition.
  [/(^|;)\s*TRUNCATE\b/im, 'truncates'],
  [/\bDELETE\s+FROM\b/i, 'deletes rows'],
  [/\bALTER\s+COLUMN\s+\S+\s+(SET\s+DATA\s+)?TYPE\b/i, 'changes a column type'],
  [/\bRENAME\s+(COLUMN|TO)\b/i, 'renames a table or column'],
  [/\bDROP\s+TYPE\b/i, 'drops a type'],
];

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
let mergeBase;
try {
  mergeBase = git('merge-base', 'HEAD', base);
} catch {
  console.error(`destructive-check: base ${base} not found (fetch it, or pass a ref)`);
  process.exit(2);
}
const added = git('diff', '--name-only', '--diff-filter=A', `${mergeBase}...HEAD`, '--', DIR)
  .split('\n')
  .filter((f) => f.endsWith('migration.sql'));

// Reviewed at a phase gate before this check existed (applied files cannot take the marker).
const approved = new Set(
  readFileSync('backend/prisma/destructive-approved.txt', 'utf8')
    .split(/\r?\n/)
    .filter((l) => l.trim() && !l.startsWith('#'))
    .map((l) => l.split('|')[0].trim()),
);

const problems = [];
for (const file of added) {
  const text = readFileSync(file, 'utf8');
  if (/^--\s*destructive-approved:\s*\S/im.test(text)) continue;
  if (approved.has(file.split('/').slice(-2)[0])) continue;
  const sql = text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split(/\r?\n/) // CRLF files: `.` does not match \r, so a comment would survive otherwise
    .map((l) => l.replace(/--.*$/, ''))
    .join('\n');
  for (const [re, what] of RULES) if (re.test(sql)) problems.push(`${file}: ${what}`);
}

if (problems.length) {
  for (const p of problems) console.error(`::error::${p} — add "-- destructive-approved: <who, why>" after review`);
  process.exit(1);
}
console.log(`destructive-check: ${added.length} new migration(s) since ${base}, none destructive without approval`);
