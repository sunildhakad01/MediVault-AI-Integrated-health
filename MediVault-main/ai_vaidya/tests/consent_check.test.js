// AI-Vaidya — consent_check.test.js | MediVault Platform
// =======================================================
// The consent gate asks the API as the signed-in user (GET /api/v1/consents/check/:id)
// and fails CLOSED: any error, timeout or non-200 answer means "no consent".
//
//   node ai_vaidya/tests/consent_check.test.js

const { checkConsent } = require('../core/consent_check');

let pass = 0, fail = 0;
const ok = (name, cond) => {
  if (cond) { pass++; console.log(`PASS  ${name}`); } else { fail++; console.log(`FAIL  ${name}`); }
};

const cred = { cookie: '__Host-mv_sid=abc; __Host-mv_csrf=xyz', csrf: 'xyz' };
const realFetch = global.fetch;
const answer = (status, body) => async (url, opts) => {
  answer.last = { url, opts };
  return { ok: status === 200, status, json: async () => body };
};

(async () => {
  global.fetch = answer(200, { success: true, data: { hasConsent: true } });
  let r = await checkConsent('patient-1', cred);
  ok('active consent → allowed', r.allowed === true);
  ok('asks the v1 route for that patient', /\/api\/v1\/consents\/check\/patient-1$/.test(answer.last.url));
  ok('forwards the session cookie', answer.last.opts.headers.cookie === cred.cookie);

  global.fetch = answer(200, { success: true, data: { hasConsent: false } });
  ok('no consent → denied', (await checkConsent('patient-1', cred)).allowed === false);

  global.fetch = answer(403, { success: false, error: { code: 'FORBIDDEN' } });
  ok('403 → denied', (await checkConsent('patient-1', cred)).allowed === false);

  global.fetch = async () => { throw new Error('ECONNREFUSED'); };
  ok('API unreachable → denied', (await checkConsent('patient-1', cred)).allowed === false);

  ok('no credential → denied without a call', (await checkConsent('patient-1', null)).allowed === false);

  global.fetch = realFetch;
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
