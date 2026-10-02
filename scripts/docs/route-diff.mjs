#!/usr/bin/env node
// Diffs the API paths the Next.js frontend calls against the routes mounted in
// the Express backend (static parse of backend/src/app.js + route files).
// Usage: node scripts/docs/route-diff.mjs [--json]
// Exit code 1 when any frontend call has no matching backend route.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const backendSrc = join(root, 'backend', 'src');
const frontend = join(root, 'MediVault-main');

// ── Backend: mount prefixes from app.js ──────────────────────────────────────
const appJs = readFileSync(join(backendSrc, 'app.js'), 'utf8');
const requireVars = Object.fromEntries(
  [...appJs.matchAll(/const (\w+)\s*=\s*require\('\.\/routes\/([\w.]+)'\)/g)].map((m) => [m[1], m[2]]),
);
const mounts = [];
for (const m of appJs.matchAll(/app\.use\('([^']+)',\s*(?:(\w+)|require\('\.\/routes\/([\w.]+)'\))\)/g)) {
  const file = m[3] || requireVars[m[2]];
  if (file) mounts.push({ prefix: m[1], file: `${file.replace(/\.js$/, '')}.js` });
}

const routes = [];
for (const { prefix, file } of mounts) {
  const src = readFileSync(join(backendSrc, 'routes', file), 'utf8');
  for (const r of src.matchAll(/router\.(get|post|put|patch|delete)\s*\(\s*'([^']*)'/g)) {
    const path = (prefix + (r[2] === '/' ? '' : r[2])).replace(/\/+$/, '') || '/';
    routes.push({ method: r[1].toUpperCase(), path, file });
  }
}
const toRegex = (p) => new RegExp('^' + p.replace(/:[\w]+/g, '[^/]+') + '$');
const compiled = routes.map((r) => ({ ...r, re: toRegex(r.path) }));

// ── Frontend: calls through apiClient / api / axios ─────────────────────────
const walk = (dir, out = []) => {
  for (const name of readdirSync(dir)) {
    if (['node_modules', '.next', 'ai_vaidya', 'public'].includes(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(jsx?|tsx?)$/.test(name)) out.push(p);
  }
  return out;
};
const calls = [];
const callRe = /\b(?:apiClient|api|axios|client)\.(get|post|put|patch|delete)\(\s*([`'"])([^`'"]+)\2/g;
for (const file of walk(frontend)) {
  const src = readFileSync(file, 'utf8');
  for (const m of src.matchAll(callRe)) {
    let raw = m[3];
    if (/^https?:/.test(raw) && !raw.includes('${API')) continue; // external URL
    raw = raw.replace(/^\$\{[^}]*API[^}]*\}/, '').replace(/^\/api(?=\/)/, '');
    if (!raw.startsWith('/')) continue;
    const path = '/api' + raw.split('?')[0].replace(/([^/])\$\{[^}]+\}$/, '$1').replace(/\$\{[^}]+\}/g, ':x').replace(/\/+$/, '');
    const line = src.slice(0, m.index).split('\n').length;
    calls.push({ method: m[1].toUpperCase(), path, at: `${file.slice(root.length + 1).replace(/\\/g, '/')}:${line}` });
  }
}

const missing = calls.filter(
  (c) => !compiled.some((r) => r.method === c.method && r.re.test(c.path.replace(/:x/g, 'X'))),
);

if (process.argv.includes('--json')) {
  console.log(JSON.stringify({ routes: routes.length, calls: calls.length, missing }, null, 2));
} else {
  console.log(`backend routes: ${routes.length}, frontend calls: ${calls.length}, unmatched: ${missing.length}`);
  for (const m of missing) console.log(`${m.method.padEnd(6)} ${m.path.padEnd(55)} ${m.at}`);
}
process.exit(missing.length ? 1 : 0);
