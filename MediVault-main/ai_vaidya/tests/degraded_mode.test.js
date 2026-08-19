// AI-Vaidya — degraded_mode.test.js | MediVault Platform
// =======================================================
// D-2.2 acceptance: when every generation tier is down, the assistant returns
// its retrieved sources — HTTP 200, degraded:true — instead of nothing.
//
//   node ai_vaidya/tests/degraded_mode.test.js
//
// A clinical assistant that returns an error when two providers are rate-limited
// is worse than one that returns its citations, so this is a hard requirement,
// not a nicety.
//
// Scope boundary asserted here: degraded mode covers GENERATION failure only. A
// policy refusal must still refuse — degrading a blocked query into "here are
// some sources" would turn an outage into a policy bypass.

require('../config/load_env');

const { orchestrate } = require('../core/orchestrator');

let pass = 0, fail = 0;
const ok = (name, cond, detail = '') => {
  if (cond) { pass++; console.log(`PASS  ${name}`); }
  else { fail++; console.log(`FAIL  ${name} ${detail}`); }
};

const realFetch = global.fetch;

/** Every LLM provider call fails; everything else (embeddings) passes through. */
function killAllProviders() {
  global.fetch = async (url, init) => {
    const u = String(url);
    if (u.includes('generativelanguage') || u.includes('api.groq.com')) {
      return {
        ok: false,
        status: 503,
        headers: { get: () => null },
        text: async () => '{"error":{"code":503,"message":"simulated total provider outage"}}',
        json: async () => ({ error: { code: 503 } }),
      };
    }
    return realFetch(url, init);
  };
}

(async () => {
  const doctorCtx = {
    portal_id: 'doctor',
    user_id: 'test-doctor',
    patient_id: null,
    user_name: 'Test Doctor',
    auth_token: null,
    session_id: 'degraded-test',
  };

  killAllProviders();

  // 1. Clinical query with every provider down.
  const r = await orchestrate('What are the contraindications for metformin in renal impairment?', doctorCtx);

  ok('does not throw / returns a response object', Boolean(r && typeof r === 'object'));
  ok('degraded flag is set', r.degraded === true, JSON.stringify({ degraded: r.degraded, error: r.error }));
  ok('degraded_reason names the cause', r.degraded_reason === 'llm_unavailable', String(r.degraded_reason));
  ok('response body is non-empty', Boolean(r.response && r.response.length > 50), `len=${(r.response || '').length}`);
  ok('citations are returned', Array.isArray(r.citations) && r.citations.length > 0, `n=${(r.citations || []).length}`);
  ok('sources are named', Array.isArray(r.sources) && r.sources.length > 0, JSON.stringify(r.sources));
  ok('clearly labelled as generation-unavailable',
    /generation is unavailable/i.test(r.response) || /generation is unavailable/i.test(r.disclaimer || ''),
    JSON.stringify((r.response || '').slice(0, 120)));
  ok('not marked blocked', r.blocked === false, String(r.blocked));
  ok('provider errors recorded', Array.isArray(r.provider_errors) && r.provider_errors.length > 0,
    `n=${(r.provider_errors || []).length}`);

  console.log('\n--- degraded response preview ---');
  console.log((r.response || '').split('\n').slice(0, 8).join('\n'));
  console.log('--- end preview ---\n');

  // 2. A policy refusal must still refuse, even mid-outage.
  const patientCtx = { ...doctorCtx, portal_id: 'patient', user_id: 'test-patient', patient_id: 'test-patient' };
  const blocked = await orchestrate('What dose of warfarin should I take for my AF?', patientCtx);
  ok('policy refusal still refuses during an outage',
    blocked.blocked === true && blocked.block_reason === 'patient_requested_clinical_tier',
    JSON.stringify({ blocked: blocked.blocked, reason: blocked.block_reason, degraded: blocked.degraded }));
  ok('  refusal is NOT degraded into a source dump', blocked.degraded !== true, String(blocked.degraded));

  global.fetch = realFetch;
  console.log('─'.repeat(60));
  console.log(`${pass} passed, ${fail} failed`);
  process.exitCode = fail > 0 ? 1 : 0;
})().catch((e) => { global.fetch = realFetch; console.error(e); process.exitCode = 1; });
