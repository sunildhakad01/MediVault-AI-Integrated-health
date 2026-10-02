#!/usr/bin/env node
// Diffs the API paths the web app calls against the routes mounted in the API.
// Usage: npm run routes:diff [-- --json]   Exit 1 when any call has no route.
import { parseBackendRoutes, parseFrontendCalls, unmatchedCalls } from './lib/routes.mjs';

const routes = parseBackendRoutes();
const calls = parseFrontendCalls();
const missing = unmatchedCalls(routes, calls);

if (process.argv.includes('--json')) {
  console.log(JSON.stringify({ routes: routes.length, calls: calls.length, missing }, null, 2));
} else {
  console.log(`backend routes: ${routes.length}, frontend calls: ${calls.length}, unmatched: ${missing.length}`);
  for (const m of missing) console.log(`${m.method.padEnd(6)} ${m.path.padEnd(55)} ${m.at}`);
}
process.exit(missing.length ? 1 : 0);
