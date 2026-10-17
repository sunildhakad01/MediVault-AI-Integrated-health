#!/usr/bin/env node
// AI-Vaidya — preflight.js | MediVault Platform
// ==============================================
// Validates AI-Vaidya configuration and proves every configured model is
// actually callable. Run at deploy time and on boot:
//
//   npm run ai:preflight
//
// Exits non-zero if configuration is fatally wrong or any model returns 404.
// A decommissioned model must never again be discovered in production by a user
// getting a worse answer from a silent fallback.

require('../config/load_env');
const { preflightModels, validateConfig, getChain } = require('../core/llm_client');

(async () => {
  console.log('AI-Vaidya preflight');
  console.log('='.repeat(60));

  const problems = validateConfig();
  const fatalConfig = problems.filter(p => p.startsWith('FATAL'));
  for (const p of problems) console.log(`  ${p}`);
  if (problems.length === 0) console.log('  config: ok');
  console.log('-'.repeat(60));

  console.log('  chain:');
  for (const t of getChain()) console.log(`    ${t.id.padEnd(10)} ${t.provider.padEnd(7)} ${t.name}`);
  console.log('-'.repeat(60));

  const { ok, results } = await preflightModels();
  console.log('-'.repeat(60));

  const gone = results.filter(r => r.fatal);
  const live = results.filter(r => r.ok);
  console.log(`  reachable tiers : ${live.length}/${results.length}`);
  console.log(`  decommissioned  : ${gone.length}`);

  if (fatalConfig.length || gone.length || live.length === 0) {
    console.error('\nPREFLIGHT FAILED');
    process.exit(1);
  }
  console.log('\nPREFLIGHT OK');
})().catch((e) => { console.error('preflight crashed:', e.message); process.exit(1); });
