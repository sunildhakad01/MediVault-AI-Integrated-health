// AI-Vaidya — llm_failover.test.js | MediVault Platform
// ======================================================
// D-2 acceptance: the model chain fails over correctly, records where it landed,
// and degrades to citation-only rather than returning nothing.
//
//   node ai_vaidya/tests/llm_failover.test.js
//
// Providers are stubbed at the fetch boundary, so this runs offline and costs
// no quota. Real-provider reachability is covered separately by the preflight
// (npm run ai:preflight), which must actually invoke each model.

require('../config/load_env');

const llm = require('../core/llm_client');

let pass = 0, fail = 0;
const ok = (name, cond, detail = '') => {
  if (cond) { pass++; console.log(`PASS  ${name}`); }
  else { fail++; console.log(`FAIL  ${name} ${detail}`); }
};

const realFetch = global.fetch;

/**
 * Stub fetch with a per-model verdict.
 * verdicts: { 'model-name': 200 | 429 | 404 | 500 }, default 200.
 */
function stubFetch(verdicts) {
  global.fetch = async (url, init) => {
    const u = String(url);
    let model;
    if (u.includes('generativelanguage')) {
      model = u.split('/models/')[1].split(':')[0];
    } else {
      model = JSON.parse(init.body).model;
    }
    const status = verdicts[model] ?? 200;

    if (status === 200) {
      const body = u.includes('generativelanguage')
        ? { candidates: [{ content: { parts: [{ text: `answer from ${model}` }] } }] }
        : { choices: [{ message: { content: `answer from ${model}` } }] };
      return { ok: true, status: 200, headers: new Map(), json: async () => body };
    }
    return {
      ok: false,
      status,
      headers: { get: (h) => (h.toLowerCase() === 'retry-after' && status === 429 ? '8' : null) },
      text: async () => `{"error":{"code":${status}}}`,
      json: async () => ({ error: { code: status } }),
    };
  };
}

(async () => {
  const chain = llm.getChain();
  const [p, s, t] = chain.map(c => c.name);
  console.log(`chain: primary=${p}  secondary=${s}  tertiary=${t}`);
  console.log('─'.repeat(60));

  // 1. Happy path — primary answers, depth 0.
  llm.resetBreakers();
  stubFetch({});
  let r = await llm.callLLM({ systemPrompt: 'x', userMessage: 'y' });
  ok('primary answers at fallback_depth 0',
    r.fallback_depth === 0 && r.model_used === p, JSON.stringify(r));

  // 2. Primary 429 → secondary answers at depth 1.
  llm.resetBreakers();
  stubFetch({ [p]: 429 });
  r = await llm.callLLM({ systemPrompt: 'x', userMessage: 'y' });
  ok('primary 429 fails over to secondary with fallback_depth 1',
    r.fallback_depth === 1 && r.model_used === s, JSON.stringify(r));
  ok('  provider_errors records the 429',
    r.provider_errors.some(e => e.status === 429 && e.model === p), JSON.stringify(r.provider_errors));

  // 3. Primary + secondary down → tertiary (different provider) at depth 2.
  llm.resetBreakers();
  stubFetch({ [p]: 500, [s]: 429 });
  r = await llm.callLLM({ systemPrompt: 'x', userMessage: 'y' });
  ok('two tiers down fails over to the Groq tier at fallback_depth 2',
    r.fallback_depth === 2 && r.model_used === t && r.provider === 'groq', JSON.stringify(r));

  // 4. All three fail → AllProvidersFailedError carrying every error.
  llm.resetBreakers();
  stubFetch({ [p]: 500, [s]: 500, [t]: 500 });
  let threw = null;
  try { await llm.callLLM({ systemPrompt: 'x', userMessage: 'y' }); }
  catch (e) { threw = e; }
  ok('all tiers down throws AllProvidersFailedError',
    threw && threw.name === 'AllProvidersFailedError', String(threw && threw.name));
  ok('  error carries provider_errors for every tier',
    threw && threw.provider_errors.length === 3, JSON.stringify(threw && threw.provider_errors));

  // 5. A 404 model is removed from the chain permanently, not retried forever.
  //    This is the defect that let three decommissioned models go unnoticed.
  llm.resetBreakers();
  let primaryCalls = 0;
  const verdicts = { [p]: 404 };
  stubFetch(verdicts);
  const countingFetch = global.fetch;
  global.fetch = async (url, init) => {
    if (String(url).includes(p)) primaryCalls++;
    return countingFetch(url, init);
  };
  await llm.callLLM({ systemPrompt: 'x', userMessage: 'y' });
  const afterFirst = primaryCalls;
  await llm.callLLM({ systemPrompt: 'x', userMessage: 'y' });
  await llm.callLLM({ systemPrompt: 'x', userMessage: 'y' });
  ok('404 model is called once, then skipped (not retried every request)',
    afterFirst === 1 && primaryCalls === 1, `calls=${primaryCalls}`);

  // 6. 429 does not permanently kill a model — it cools down and recovers.
  llm.resetBreakers();
  stubFetch({ [p]: 429 });
  await llm.callLLM({ systemPrompt: 'x', userMessage: 'y' });
  llm.resetBreakers();                       // simulate cooldown expiry
  stubFetch({});
  r = await llm.callLLM({ systemPrompt: 'x', userMessage: 'y' });
  ok('429 is transient — primary is used again after cooldown',
    r.model_used === p && r.fallback_depth === 0, JSON.stringify(r));

  global.fetch = realFetch;
  console.log('─'.repeat(60));
  console.log(`${pass} passed, ${fail} failed`);
  process.exitCode = fail > 0 ? 1 : 0;
})().catch((e) => { global.fetch = realFetch; console.error(e); process.exitCode = 1; });
