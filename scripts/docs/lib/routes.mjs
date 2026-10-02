// Static parse of the Express route table and of the web app's API calls.
// Replaced by the OpenAPI document once routes move to the route builder (Phase 5).
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const backendSrc = join(root, 'backend', 'src');
const frontend = join(root, 'MediVault-main');
const rel = (p) => p.slice(root.length + 1).replace(/\\/g, '/');

/** Splits "a, b(c, d), e" at top-level commas. */
const splitArgs = (s) => {
  const out = [];
  let depth = 0;
  let cur = '';
  for (const ch of s) {
    if ('([{'.includes(ch)) depth++;
    if (')]}'.includes(ch)) depth--;
    if (ch === ',' && depth === 0) {
      out.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
};

/** Middleware expressions between the path and the handler of a router call. */
const middlewareAt = (src, from) => {
  let depth = 1;
  let i = from;
  while (i < src.length && depth > 0) {
    const ch = src[i];
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    i++;
  }
  const args = splitArgs(src.slice(from, i - 1));
  const mws = [];
  for (const a of args) {
    if (/^async\b|^\(|^function\b|=>/.test(a)) break;
    mws.push(a.replace(/\s+/g, ' '));
  }
  // A trailing controller reference (`authController.login`) is the handler.
  if (mws.length && /^\w+\.\w+$/.test(mws[mws.length - 1])) mws.pop();
  return mws;
};

export function parseBackendRoutes() {
  const appJs = readFileSync(join(backendSrc, 'app.js'), 'utf8');
  const requireVars = Object.fromEntries(
    [...appJs.matchAll(/const (\w+)\s*=\s*require\('\.\/routes\/([\w.]+)'\)/g)].map((m) => [m[1], m[2]]),
  );
  // Phase 3+ modules: `const { authRouter } = require('./modules/auth/routes.ts')`.
  const moduleVars = Object.fromEntries(
    [...appJs.matchAll(/const \{ (\w+) \}\s*=\s*require\('\.\/(modules\/[\w/.-]+)'\)/g)].map((m) => [m[1], m[2]]),
  );
  const mounts = [];
  for (const m of appJs.matchAll(/app\.use\('([^']+)',\s*(?:(\w+)|require\('\.\/routes\/([\w.]+)'\))\)/g)) {
    if (moduleVars[m[2]]) {
      mounts.push({ prefix: m[1], path: join(backendSrc, moduleVars[m[2]]), routerVar: m[2] });
      continue;
    }
    const file = m[3] || requireVars[m[2]];
    if (file) mounts.push({ prefix: m[1], path: join(backendSrc, 'routes', `${file.replace(/\.js$/, '')}.js`), routerVar: 'router' });
  }
  const routes = [];
  for (const { prefix, path, routerVar } of mounts) {
    const src = readFileSync(path, 'utf8');
    // router.use(...) guards apply to every route in the file (optionally under a sub-path).
    const routerGuards = [...src.matchAll(new RegExp(`${routerVar}\\.use\\(\\s*(?:'([^']*)',\\s*)?`, 'g'))].map((m) => ({
      sub: m[1] || '',
      mws: middlewareAt(src, m.index + m[0].length),
    }));
    for (const m of src.matchAll(new RegExp(`${routerVar}\\.(get|post|put|patch|delete)\\s*\\(\\s*'([^']*)'\\s*,?`, 'g'))) {
      const sub = m[2] === '/' ? '' : m[2];
      const fullPath = (prefix + sub).replace(/\/+$/, '') || '/';
      const own = middlewareAt(src, m.index + m[0].length);
      const inherited = routerGuards.filter((g) => !g.sub || sub.startsWith(g.sub.replace(/\/:[^/]+.*$/, '/'))).flatMap((g) => g.mws);
      const mws = [...inherited, ...own];
      routes.push({
        method: m[1].toUpperCase(),
        path: fullPath,
        middleware: mws,
        authenticated: mws.some((x) => /^authenticate\b|^auth\(|^\.\.\.platformAdmin$/.test(x)),
        source: `${rel(path)}:${src.slice(0, m.index).split('\n').length}`,
      });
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
