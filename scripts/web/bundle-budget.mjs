#!/usr/bin/env node
// Brief §6 Phase 8.10 / Gate 8: first-load JS per route ≤ 250 KB gzipped. Applied to every
// page (stricter than "clinical routes"). Run after `npm run build -w MediVault-main`.
//   node scripts/web/bundle-budget.mjs [--json report.json]
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';

const BUDGET = 250 * 1000; // bytes, gzipped
const root = fileURLToPath(new URL('../..', import.meta.url));
const next = join(root, 'MediVault-main', process.env.NEXT_DIST_DIR || '.next');
const manifestPath = join(next, 'build-manifest.json');
if (!existsSync(manifestPath)) {
  console.error('bundle-budget: no build — run `npm run build -w MediVault-main` first');
  process.exit(1);
}
const { pages } = JSON.parse(readFileSync(manifestPath, 'utf8'));
const sizes = new Map();
const gz = (f) => {
  if (!sizes.has(f)) sizes.set(f, f.endsWith('.js') ? gzipSync(readFileSync(join(next, f)), { level: 9 }).length : 0);
  return sizes.get(f);
};

const shared = new Set(pages['/_app'] ?? []);
const rows = Object.keys(pages)
  .filter((r) => !r.startsWith('/_') && !r.startsWith('/api/'))
  .sort()
  .map((route) => {
    const files = new Set([...shared, ...pages[route]]);
    const bytes = [...files].reduce((n, f) => n + gz(f), 0);
    return { route, kb: Math.round(bytes / 100) / 10, over: bytes > BUDGET };
  });

const sharedKb = Math.round([...shared].reduce((n, f) => n + gz(f), 0) / 100) / 10;
const width = Math.max(...rows.map((r) => r.route.length));
console.log(`first-load JS (gzip), budget ${BUDGET / 1000} kB; shared by all pages: ${sharedKb} kB`);
for (const r of rows) console.log(`${r.over ? '✗' : ' '} ${r.route.padEnd(width)}  ${String(r.kb).padStart(6)} kB`);

const jsonAt = process.argv.indexOf('--json');
if (jsonAt !== -1) writeFileSync(process.argv[jsonAt + 1], JSON.stringify({ budgetKb: BUDGET / 1000, sharedKb, rows }, null, 2));

const over = rows.filter((r) => r.over);
if (over.length) {
  console.error(`bundle-budget failed: ${over.length} route(s) over ${BUDGET / 1000} kB`);
  process.exit(1);
}
console.log(`bundle-budget passed: ${rows.length} routes within ${BUDGET / 1000} kB`);
