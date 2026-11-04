// Module docs (brief §10): docs/modules/<module>.md, one per backend domain. The facts — files, routes,
// tables, permissions, tests — come from the code; purpose, invariants and known gaps from
// scripts/docs/module-notes.mjs. docs/modules/platform-*.md are hand-written and stay separate.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { root } from './lib/routes.mjs';
import { NOTES } from './module-notes.mjs';

const MODULES = join(root, 'backend', 'src', 'modules');
const cell = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');

const walk = (dir, out = []) => {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name !== 'node_modules' && name !== '__snapshots__') walk(p, out);
    } else if (/\.(ts|js|mjs|mts|tsx)$/.test(name)) out.push(p);
  }
  return out;
};
const rel = (p) => p.slice(root.length + 1).replace(/\\/g, '/');

export const moduleNames = () =>
  readdirSync(MODULES)
    .filter((m) => statSync(join(MODULES, m)).isDirectory())
    .sort();

let testsCache;
const testFiles = () =>
  (testsCache ??= [...walk(join(root, 'backend', 'tests')), ...walk(join(root, 'e2e'))]
    .filter((f) => /\.(test|spec)\./.test(f))
    .map((f) => ({ file: rel(f), text: readFileSync(f, 'utf8') }))
    .sort((a, b) => a.file.localeCompare(b.file)));

/** The Prisma models a module's code touches (model delegates → Model). */
function modelsOf(files, modelNames) {
  const byDelegate = new Map(modelNames.map((m) => [m[0].toLowerCase() + m.slice(1), m]));
  const found = new Set();
  for (const f of files) {
    for (const m of readFileSync(f, 'utf8').matchAll(/\.(\w+)\s*\.(?:find|create|update|upsert|delete|count|aggregate|groupBy)\w*\(/g)) {
      if (byDelegate.has(m[1])) found.add(byDelegate.get(m[1]));
    }
  }
  return [...found].sort();
}

/** One file's body lines for a module. */
export function moduleDoc(name, { routes, ACTIONS, CAPABILITIES, ROLES, modelNames, header }) {
  const note = NOTES[name];
  if (!note) throw new Error(`scripts/docs/module-notes.mjs has no entry for module "${name}"`);
  const dir = join(MODULES, name);
  const files = walk(dir).filter((f) => !f.endsWith('package.json'));
  const mine = routes
    .filter((r) => String(r.file).split('\\').join('/').includes(`backend/src/modules/${name}/`))
    .sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
  const prefixes = [...new Set(mine.map((r) => r.path.split('/').slice(0, 4).join('/')))];
  const tests = testFiles()
    .filter((t) => t.text.includes(`modules/${name}/`) || prefixes.some((p) => p.replace(/^\/api/, '').length > 3 && t.text.includes(p.replace(/^\/api/, ''))))
    .map((t) => t.file);
  const actions = [...new Set(mine.map((r) => r.spec.action).filter(Boolean))].sort();
  const who = (cap) => ROLES.filter((r) => cap.grants[r].level !== 'none').map((r) => `${r} (${cap.grants[r].level})`).join(', ');
  const models = modelsOf(files, modelNames);
  return [
    ...header(`modules/${name} — ${note.title}`),
    note.purpose,
    '',
    '## Files',
    '',
    ...files.map((f) => `- \`${rel(f)}\``).sort(),
    ...(note.web ?? []).map((f) => `- \`${f}\``),
    '',
    `## API (${mine.length} routes; contract: [endpoints](../generated/endpoints.md))`,
    '',
    ...(mine.length
      ? [
          '| Method | Path | Policy | PHI | Summary |',
          '|---|---|---|---|---|',
          ...mine.map((r) => {
            const policy = r.spec.public !== undefined ? 'public' : r.spec.selfGuarded !== undefined ? 'session guard' : `\`${r.spec.action}\``;
            return `| ${r.method} | \`${r.path.replace(/^\/api\/v1/, '')}\` | ${policy} | ${ACTIONS[r.spec.action]?.phi ?? ''} | ${cell(r.spec.meta?.summary ?? r.spec.summary ?? '')} |`;
          }),
        ]
      : ['No routes of its own.']),
    '',
    '## Data ([schema](../generated/schema.md))',
    '',
    models.length ? models.map((m) => `\`${m}\``).join(', ') : 'No tables of its own.',
    '',
    ...(actions.length
      ? [
          '## Permissions ([matrix](../generated/permissions.md))',
          '',
          ...actions.map((a) => {
            const def = ACTIONS[a];
            const cap = CAPABILITIES.find((c) => c.id === def?.capability);
            return `- \`${a}\` → \`${def?.capability ?? '?'}\`: ${cap ? who(cap) || 'nobody' : '—'}`;
          }),
          '',
        ]
      : []),
    '## Invariants',
    '',
    ...note.invariants.map((i) => `- ${i}`),
    '',
    '## Tests',
    '',
    ...(tests.length ? tests.map((t) => `- \`${t}\``) : ['- None name this module directly; covered through the journeys that use it.']),
    '',
    '## Known gaps',
    '',
    ...(note.gaps?.length ? note.gaps.map((g) => `- ${g}`) : ['- None recorded.']),
  ];
}
