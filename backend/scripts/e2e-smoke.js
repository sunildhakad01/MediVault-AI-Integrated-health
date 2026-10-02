/* E2E pass against the live backend on :3002 (session cookies, CSRF, OTP, TOTP).
 * Prints PASS/FAIL per step. Needs Mailpit (dev OTP delivery) and the fixtures
 * from `node scripts/e2e-seed.js` (which also resets the synthetic users' TOTP).
 *   node scripts/e2e-smoke.js <patientId> <doctorId> <appointmentId>            */
require('dotenv').config({ path: __dirname + '/../.env', quiet: true });
const { generateSync } = require('otplib');

const API = process.env.E2E_API || 'http://localhost:3002/api';
const MAIL = process.env.E2E_MAILPIT || 'http://127.0.0.1:8025';
const PIN = process.env.SEED_USER_PIN;
const PASSWORD = process.env.SEED_USER_PASSWORD;
const IDS = { patientId: process.argv[2], doctorId: process.argv[3], appointmentId: process.argv[4] };

let passed = 0, failed = 0;
const ok = (name, cond, detail = '') => {
  if (cond) { passed++; console.log(`PASS  ${name}`); }
  else { failed++; console.log(`FAIL  ${name} ${detail}`); }
};

/** A browser: cookie jar + CSRF echo, nothing in any storage the page can read except the CSRF cookie. */
const browser = () => {
  const jar = new Map();
  const call = async (method, url, body) => {
    const headers = {};
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (jar.size) headers.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    if (jar.has('__Host-mv_csrf')) headers['x-csrf-token'] = jar.get('__Host-mv_csrf');
    const res = await fetch(API + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    for (const c of res.headers.getSetCookie()) {
      const pair = c.split(';')[0];
      const i = pair.indexOf('=');
      const [k, v] = [pair.slice(0, i), pair.slice(i + 1)];
      if (!v || /Expires=Thu, 01 Jan 1970/.test(c)) jar.delete(k); else jar.set(k, v);
    }
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data };
  };
  return {
    jar,
    get: (u) => call('GET', u),
    post: (u, b = {}) => call('POST', u, b),
    put: (u, b = {}) => call('PUT', u, b),
  };
};

async function otpFor(address, after) {
  for (let i = 0; i < 30; i++) {
    const list = await (await fetch(`${MAIL}/api/v1/messages?limit=30`)).json();
    const m = list.messages.find((x) => x.To.some((t) => t.Address.toLowerCase() === address) && new Date(x.Created) >= after);
    if (m) {
      const full = await (await fetch(`${MAIL}/api/v1/message/${m.ID}`)).json();
      const code = (full.HTML || full.Text).match(/>(\d{6})</) || (full.Text || '').match(/\b(\d{6})\b/);
      if (code) return code[1];
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`no OTP delivered to ${address}`);
}

(async () => {
  if (!PIN || !PASSWORD) throw new Error('SEED_USER_PIN and SEED_USER_PASSWORD must be set (backend/.env)');

  // 1. Patient sign-in: PIN, then OTP for this new device
  const patient = browser();
  const t0 = new Date(Date.now() - 2000);
  let r = await patient.post('/v1/auth/login', { identifier: 'e2e.patient@test.mv', secret: PIN });
  ok('patient PIN accepted; new device needs OTP', r.data?.data?.next === 'OTP_REQUIRED', JSON.stringify(r.data));
  r = await patient.post('/v1/auth/login/otp', { otpHandle: r.data?.data?.otpHandle, code: await otpFor('e2e.patient@test.mv', t0) });
  ok('patient signed in with OTP', r.data?.data?.next === 'DONE', JSON.stringify(r.data));

  // 2. Doctor sign-in: password, then mandatory TOTP enrolment
  const doctor = browser();
  r = await doctor.post('/v1/auth/login', { identifier: 'e2e.doctor@test.mv', secret: PASSWORD });
  ok('doctor password accepted; TOTP enrolment required', r.data?.data?.next === 'MFA_ENROLLMENT_REQUIRED', JSON.stringify(r.data));
  r = await doctor.post('/v1/auth/mfa/totp/enroll');
  const totpSecret = r.data?.data?.secret;
  r = await doctor.post('/v1/auth/mfa/totp/confirm', { code: generateSync({ secret: totpSecret }) });
  ok('doctor enrolled TOTP and signed in', r.data?.data?.next === 'DONE', JSON.stringify(r.data));

  // 3. Doctor blocked without consent
  const noConsent = await doctor.get(`/consents/summary/${IDS.patientId}`);
  ok('doctor blocked without consent (CONSENT_REQUIRED)',
    noConsent.status === 403 && noConsent.data.code === 'CONSENT_REQUIRED', `status=${noConsent.status}`);
  const labBlocked = await doctor.get(`/lab/reports/patient/${IDS.patientId}`);
  ok('lab reports gated without consent', labBlocked.status === 403, `status=${labBlocked.status}`);

  // 4. Patient grants consent
  const grant = await patient.post('/consents', { doctorId: IDS.doctorId });
  ok('patient grants consent', grant.status === 201, `status=${grant.status} ${JSON.stringify(grant.data).slice(0, 120)}`);
  const consentId = grant.data?.data?.id;

  // 5. Clinical summary now works, with flags
  const summary = await doctor.get(`/consents/summary/${IDS.patientId}`);
  const flags = summary.data?.data?.flags || [];
  ok('clinical summary after consent', summary.status === 200, `status=${summary.status}`);
  ok('summary flags include penicillin allergy', flags.some((f) => /penicillin/i.test(f.label)), JSON.stringify(flags));

  // 6. Prescribe aspirin → warfarin interaction + safety block (sign-in just happened: step-up is fresh)
  const rx = { patientId: IDS.patientId, medicines: [{ name: 'Aspirin 75mg', dose: '75mg', frequency: 'OD', duration: '30d' }] };
  const rx1 = await doctor.post('/prescriptions', rx);
  ok('prescription blocked by drug-safety (warfarin+aspirin)',
    rx1.status === 409 && rx1.data.code === 'SAFETY_WARNINGS', `status=${rx1.status} ${JSON.stringify(rx1.data).slice(0, 160)}`);
  const rx2 = await doctor.post('/prescriptions', { ...rx, overrideSafetyWarnings: true });
  ok('prescription with explicit override', rx2.status === 201, `status=${rx2.status} ${JSON.stringify(rx2.data).slice(0, 160)}`);

  // 7. Patient rates the completed appointment
  const rate = await patient.post('/ratings', { appointmentId: IDS.appointmentId, stars: 5, review: 'Excellent care' });
  ok('patient rates completed appointment', rate.status === 201 || rate.status === 409, `status=${rate.status}`);
  const docRating = await browser().get(`/ratings/doctor/${IDS.doctorId}`);
  ok('doctor public rating aggregate', docRating.status === 200 && docRating.data.data.ratingCount >= 1,
    `status=${docRating.status} count=${docRating.data?.data?.ratingCount}`);

  // 8. Search filters
  const search = await browser().get('/doctor/search/available?city=Indore&minRating=4&consultationType=online');
  ok('doctor search with city+rating+online filters',
    search.status === 200 && (search.data.data || []).some((d) => d.id === IDS.doctorId),
    `status=${search.status} n=${search.data?.data?.length}`);

  // 9. Records vault + ABHA link
  const vault = await patient.get('/records');
  ok('patient records vault list', vault.status === 200, `status=${vault.status}`);
  const abha = await patient.post('/patient/abha/link', { abhaId: '12345678901234' });
  ok('ABHA linkage', abha.status === 200, `status=${abha.status} ${JSON.stringify(abha.data).slice(0, 120)}`);

  // 10. Patient revokes consent → doctor blocked again
  const revoke = await patient.put(`/consents/${consentId}/revoke`);
  ok('patient revokes consent', revoke.status === 200, `status=${revoke.status}`);
  const afterRevoke = await doctor.get(`/consents/summary/${IDS.patientId}`);
  ok('doctor blocked after revoke', afterRevoke.status === 403, `status=${afterRevoke.status}`);

  // 11. Logout revokes the server-side session: the old cookie is useless
  const oldCookies = new Map(patient.jar);
  const logout = await patient.post('/v1/auth/logout');
  ok('logout', logout.status === 200, `status=${logout.status}`);
  const replay = browser();
  for (const [k, v] of oldCookies) replay.jar.set(k, v);
  const afterLogout = await replay.get('/patient/profile');
  ok('revoked session rejected after logout', afterLogout.status === 401, `status=${afterLogout.status}`);

  // 12. Compliance report is tenant-scoped since Phase 0 (B-03): anonymous callers are refused
  const compliance = await browser().get('/hospital/any/compliance');
  ok('compliance report refused anonymously', compliance.status === 401, `status=${compliance.status}`);

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('E2E crashed:', e.message); process.exit(1); });
