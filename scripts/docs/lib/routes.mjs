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
    if (['node_modules', '.next', 'ai_vaidya', 'public'].includes(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(jsx?|tsx?)$/.test(name)) out.push(p);
  }
  return out;
};

export function parseFrontendCalls() {
  const calls = [];
  const callRe = /\b(?:apiClient|api|axios|client)\.(get|post|put|patch|delete)\(\s*([`'"])([^`'"]+)\2/g;
  for (const file of walk(frontend)) {
    const src = readFileSync(file, 'utf8');
    for (const m of src.matchAll(callRe)) {
      let raw = m[3];
      if (/^https?:/.test(raw) && !raw.includes('${API')) continue;
      raw = raw.replace(/^\$\{[^}]*API[^}]*\}/, '').replace(/^\/api(?=\/)/, '');
      if (!raw.startsWith('/')) continue;
      const path =
        '/api' +
        raw
          .split('?')[0]
          .replace(/([^/])\$\{[^}]+\}$/, '$1')
          .replace(/\$\{[^}]+\}/g, ':x')
          .replace(/\/+$/, '');
      calls.push({ method: m[1].toUpperCase(), path, at: `${rel(file)}:${src.slice(0, m.index).split('\n').length}` });
    }
  }
  return calls;
}

export function unmatchedCalls(routes, calls) {
  const compiled = routes.map((r) => ({ ...r, re: new RegExp('^' + r.path.replace(/:[\w]+/g, '[^/]+') + '$') }));
  return calls.filter((c) => !compiled.some((r) => r.method === c.method && r.re.test(c.path.replace(/:x/g, 'X'))));
}
