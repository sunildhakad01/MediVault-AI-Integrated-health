// The API's routes (from the generated OpenAPI document) and a static parse of the web app's API calls.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const frontend = join(root, 'MediVault-main');
const rel = (p) => p.slice(root.length + 1).replace(/\\/g, '/');

/** Routes from the generated OpenAPI document (packages/contracts/openapi.json, kept current by docs:check). */
export function parseBackendRoutes() {
  const spec = JSON.parse(readFileSync(join(root, 'packages', 'contracts', 'openapi.json'), 'utf8'));
  const routes = [];
  for (const [path, ops] of Object.entries(spec.paths)) {
    for (const [method, op] of Object.entries(ops)) {
      routes.push({ method: method.toUpperCase(), path: path.replace(/\{(\w+)\}/g, ':$1'), validated: !!op['x-validated'], operationId: op.operationId });
    }
  }
  return routes;
}

const walk = (dir, out = []) => {
  for (const name of readdirSync(dir)) {
    if (['node_modules', '.next', '.next-build', 'ai_vaidya', 'public'].includes(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(jsx?|tsx?)$/.test(name)) out.push(p);
  }
  return out;
};

export function parseFrontendCalls() {
  const calls = [];
  // apiClient / apiFetch paths are relative to its baseURL (/api): a leading /api there is a bug
  // (/api/api/...) and is kept so the call shows as unmatched. Other clients use absolute paths.
  // `\s*` before the method: chained calls (apiClient\n  .get(...)) count too.
  const callRe = /\b(apiClient|api|axios|client)\s*\.(get|post|put|patch|delete)\(\s*([`'"])([^`'"]+)\3/g;
  const fetchRe = /\b(apiFetch|fetch)\(\s*([`'"])([^`'"]+)\2(?:\s*,\s*\{[^}]*?method:\s*['"](\w+)['"])?/g;
  const normalise = (raw) =>
    '/api' +
    raw
      .split('?')[0]
      .replace(/([^/])\$\{[^}]+\}$/, '$1')
      .replace(/\$\{[^}]+\}/g, ':x')
      .replace(/\/+$/, '');
  for (const file of walk(frontend)) {
    const src = readFileSync(file, 'utf8');
    const at = (m) => `${rel(file)}:${src.slice(0, m.index).split('\n').length}`;
    for (const m of src.matchAll(callRe)) {
      let raw = m[4];
      if (/^https?:/.test(raw) && !raw.includes('${API')) continue;
      raw = raw.replace(/^\$\{[^}]*API[^}]*\}/, '');
      if (m[1] !== 'apiClient') raw = raw.replace(/^\/api(?=\/)/, '');
      if (!raw.startsWith('/')) continue;
      calls.push({ method: m[2].toUpperCase(), path: normalise(raw), at: at(m) });
    }
    for (const m of src.matchAll(fetchRe)) {
      let raw = m[3];
      if (m[1] === 'fetch') {
        if (!raw.startsWith('/api/')) continue;
        raw = raw.slice(4);
      }
      if (!raw.startsWith('/')) continue;
      calls.push({ method: (m[4] || 'GET').toUpperCase(), path: normalise(raw), at: at(m) });
    }
  }
  return calls;
}

export function unmatchedCalls(routes, calls) {
  const compiled = routes.map((r) => ({ ...r, re: new RegExp('^' + r.path.replace(/:[\w]+/g, '[^/]+') + '$') }));
  return calls.filter((c) => !compiled.some((r) => r.method === c.method && r.re.test(c.path.replace(/:x/g, 'X'))));
}
