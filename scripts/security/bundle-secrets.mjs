#!/usr/bin/env node
// V12 / brief §6 Phase 8.12: the built client bundle must not contain secrets or the names
// of server-only environment variables. Run after `npm run build -w MediVault-main`.
//   node scripts/security/bundle-secrets.mjs
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { ENV } from '../../backend/src/platform/config/spec.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const dir = join(root, 'MediVault-main', process.env.NEXT_DIST_DIR || '.next', 'static');
if (!existsSync(dir)) {
  console.error(`bundle-secrets: no client build at MediVault-main/${process.env.NEXT_DIST_DIR || '.next'}/static — run the web build first (NEXT_DIST_DIR names another build folder)`);
  process.exit(1);
}

const files = [];
(function walk(d) {
  for (const name of readdirSync(d)) {
    const p = join(d, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.(js|css|json|map|html)$/.test(name)) files.push(p);
  }
})(dir);

// 1. Names of every server-only variable the API declares secret, plus web server-only ones.
const names = [...Object.entries(ENV).filter(([, v]) => v.secret).map(([k]) => k), 'MV_KEK', 'BACKEND_URL', 'DATABASE_URL'];
// 2. Shapes of credentials that must never ship to a browser.
const SHAPES = [
  ['private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['database URL with password', /postgres(?:ql)?:\/\/[^:\s"'/]+:[^@\s"']+@/],
  ['redis URL with password', /rediss?:\/\/[^@\s"']*:[^@\s"']+@/],
  ['Google API key', /AIza[0-9A-Za-z_-]{35}/],
  ['OpenAI-style key', /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}/],
  ['Anthropic key', /\bsk-ant-[A-Za-z0-9_-]{20,}/],
  ['GitHub token', /\bgh[pousr]_[A-Za-z0-9]{36}/],
  ['Slack token', /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
  ['AWS access key', /\bAKIA[0-9A-Z]{16}\b/],
];
// 3. Actual values of secrets from the environment and the local .env files (CI injects
//    test values). Only the variable name is ever reported, never the value.
const fromFiles = ['.env', 'backend/.env', 'MediVault-main/.env.local']
  .map((p) => join(root, p))
  .filter(existsSync)
  .map((p) => dotenv.parse(readFileSync(p)));
const values = [];
for (const n of names) {
  for (const src of [process.env, ...fromFiles]) {
    const v = src[n];
    if (typeof v === 'string' && v.length >= 12) values.push([n, v]);
  }
}

const problems = [];
for (const f of files) {
  const text = readFileSync(f, 'utf8');
  const rel = relative(root, f);
  for (const n of names) if (new RegExp(`\\b${n}\\b`).test(text)) problems.push(`${rel}: server-only variable name ${n}`);
  for (const [label, re] of SHAPES) if (re.test(text)) problems.push(`${rel}: looks like a ${label}`);
  for (const [n, v] of values) if (text.includes(v)) problems.push(`${rel}: contains the value of ${n}`);
}

if (problems.length) {
  console.error(`bundle-secrets failed (${problems.length}):\n  ${problems.join('\n  ')}`);
  process.exit(1);
}
console.log(`bundle-secrets passed: ${files.length} client files, ${names.length} secret names, ${SHAPES.length} credential shapes, ${values.length} live values checked`);
