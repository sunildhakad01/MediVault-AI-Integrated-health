// AI-Vaidya — portal_intents.test.js | MediVault Platform
// ========================================================
// D-1 regression suite: proves each portal's AI accepts the queries it should
// and refuses the ones it must, with an accurate machine-readable block_reason.
//
// Exercises the real decision path — classifyIntent() (which calls Groq when a
// key is present) → checkIntentAllowed() → blockReasonFor() — but NOT the
// answering pipeline, so a full run is seconds rather than minutes and does not
// burn generation quota.
//
//   node ai_vaidya/tests/portal_intents.test.js
//   node ai_vaidya/tests/portal_intents.test.js --repeat 10
//
// --repeat N runs the whole fixture N times and fails unless every run produces
// byte-identical verdicts. That is the check for the *intermittency* half of
// D-1: before the fix the classifier was never told which portal it was
// classifying for, so the same query passed or failed between runs.

require('../config/load_env');

const fs = require('fs');
const path = require('path');
const {
  classifyIntent,
  checkIntentAllowed,
  blockReasonFor,
  detectEmergency,
} = require('../core/intent_classifier');

const FIXTURE = path.join(__dirname, 'fixtures', 'portal_intents.json');
const { cases } = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));

const repeatArg = process.argv.indexOf('--repeat');
const REPEAT = repeatArg > -1 ? Math.max(1, parseInt(process.argv[repeatArg + 1], 10) || 1) : 1;

// Groq's free tier limits tokens-per-minute. Firing the whole fixture as fast as
// the event loop allows self-inflicts 429s, which demote calls to the heuristic
// and would make this measure the rate limiter rather than the classifier.
// --delay paces the run to something a real user population would produce.
const delayArg = process.argv.indexOf('--delay');
const DELAY_MS = delayArg > -1 ? Math.max(0, parseInt(process.argv[delayArg + 1], 10) || 0) : 0;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// Count how often the Groq path fell back to heuristics, so a "stable" result
// that is only stable because the LLM was unreachable cannot be mistaken for
// a genuinely deterministic one.
let fallbackCount = 0;
const origWarn = console.warn;
console.warn = (...args) => {
  if (String(args[0] || '').includes('Groq fallback')) fallbackCount++;
  else origWarn(...args);
};

/** Resolve one fixture case to a verdict, mirroring orchestrator steps 1→5. */
async function evaluate(c) {
  if (detectEmergency(c.query)) {
    return { verdict: 'allowed', intent: 'emergency_triage', reason: null };
  }
  const cls = await classifyIntent(c.query, c.portal);
  const allowed = checkIntentAllowed(cls.intent, c.portal);
  return {
    verdict: allowed ? 'allowed' : 'blocked',
    intent: cls.intent,
    reason: allowed ? null : blockReasonFor(cls.intent, c.portal),
  };
}

function checkExpectations(c, got) {
  if (got.verdict !== c.expect) {
    return `expected ${c.expect}, got ${got.verdict} (intent=${got.intent})`;
  }
  if (c.expect !== 'blocked') return null;
  if (c.reason && got.reason !== c.reason) {
    return `expected block_reason=${c.reason}, got ${got.reason} (intent=${got.intent})`;
  }
  if (c.reason_any_of && !c.reason_any_of.includes(got.reason)) {
    return `expected block_reason in [${c.reason_any_of}], got ${got.reason} (intent=${got.intent})`;
  }
  return null;
}

(async () => {
  const runs = [];
  let failures = 0;

  for (let run = 1; run <= REPEAT; run++) {
    const results = {};
    for (const c of cases) {
      const got = await evaluate(c);
      results[c.id] = got;
      if (DELAY_MS) await sleep(DELAY_MS);

      if (run === 1) {
        const err = checkExpectations(c, got);
        const tag = c.d1 ? ' [D-1]' : '';
        if (err) {
          failures++;
          console.log(`FAIL  [${c.portal.padEnd(8)}] ${c.id.padEnd(24)}${tag} ${err}`);
        } else {
          const detail = got.verdict === 'blocked' ? `${got.verdict}:${got.reason}` : got.verdict;
          console.log(`PASS  [${c.portal.padEnd(8)}] ${c.id.padEnd(24)}${tag} ${detail} (${got.intent})`);
        }
      }
    }
    runs.push(results);
    if (REPEAT > 1) console.log(`run ${run}/${REPEAT} complete (fallbacks so far: ${fallbackCount})`);
  }

  // Stability: every run must agree with run 1 on verdict AND reason.
  let unstable = 0;
  if (REPEAT > 1) {
    for (const c of cases) {
      const base = runs[0][c.id];
      for (let r = 1; r < runs.length; r++) {
        const cur = runs[r][c.id];
        if (cur.verdict !== base.verdict || cur.reason !== base.reason) {
          unstable++;
          console.log(`UNSTABLE  ${c.id}: run1=${base.verdict}/${base.reason}/${base.intent} run${r + 1}=${cur.verdict}/${cur.reason}/${cur.intent}`);
          break;
        }
      }
    }
  }

  const d1 = cases.filter(c => c.d1);
  const d1Ok = d1.filter(c => runs[0][c.id].verdict === 'allowed').length;

  console.log('─'.repeat(60));
  console.log(`cases: ${cases.length}  (patient/doctor/hospital/admin = ` +
    ['patient', 'doctor', 'hospital', 'admin'].map(p => cases.filter(c => c.portal === p).length).join('/') + ')');
  console.log(`expectations: ${cases.length - failures} passed, ${failures} failed`);
  console.log(`D-1 previously-refused queries now answered: ${d1Ok}/${d1.length}`);
  if (REPEAT > 1) {
    console.log(`stability: ${REPEAT} runs, ${unstable} unstable case(s)`);
  }
  console.log(`classifier fallbacks to heuristic (Groq unavailable): ${fallbackCount}`);
  console.log('─'.repeat(60));

  process.exit(failures + unstable > 0 ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
