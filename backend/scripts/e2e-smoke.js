/* E2E pass against the live backend on :3002 (session cookies, CSRF, OTP, TOTP).
 * Prints PASS/FAIL per step. Needs Mailpit (dev OTP delivery) and the fixtures
 * from `node scripts/e2e-seed.js` (which also resets the synthetic users' TOTP).
 *   node scripts/e2e-smoke.js <patientId> <doctorId> <appointmentId>            */
require('dotenv').config({ path: __dirname + '/../.env', quiet: true });
const { randomUUID } = require('node:crypto');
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
  const call = async (method, url, body, idempotent = false) => {
    const headers = {};
    if (idempotent) headers['idempotency-key'] = randomUUID();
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
    const data = res.headers.get('content-type')?.includes('json') ? await res.json() : {};
    // v1 errors carry the code under error.code
    return { status: res.status, data: { ...data, code: data?.error?.code ?? data?.code } };
  };
  /** multipart/form-data upload (one file + text fields); the body comes back raw for downloads. */
  const upload = async (url, fields, filename, bytes, type = 'application/octet-stream') => {
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) form.append(k, v);
    form.append('file', new Blob([bytes], { type }), filename);
    const headers = { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') };
    if (jar.has('__Host-mv_csrf')) headers['x-csrf-token'] = jar.get('__Host-mv_csrf');
    const res = await fetch(API + url, { method: 'POST', headers, body: form });
    const data = res.headers.get('content-type')?.includes('json') ? await res.json() : {};
    return { status: res.status, data: { ...data, code: data?.error?.code ?? data?.code } };
  };
  const download = async (url) => {
    const headers = { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') };
    const res = await fetch(API + url, { headers });
    return { status: res.status, headers: res.headers, body: Buffer.from(await res.arrayBuffer()) };
  };
  return {
    jar,
    upload,
    download,
    get: (u) => call('GET', u),
    post: (u, b = {}) => call('POST', u, b),
    /** Unsafe write that needs an Idempotency-Key (a fresh one per call). */
    postOnce: (u, b = {}) => call('POST', u, b, true),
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
  const noConsent = await doctor.get(`/v1/consents/summary/${IDS.patientId}`);
  ok('doctor blocked without consent (CONSENT_REQUIRED)',
    noConsent.status === 403 && noConsent.data.code === 'CONSENT_REQUIRED', `status=${noConsent.status}`);
  const labBlocked = await doctor.get(`/v1/lab/reports/patient/${IDS.patientId}`);
  ok('lab reports gated without consent', labBlocked.status === 403, `status=${labBlocked.status}`);

  // 4. Patient grants consent
  const grant = await patient.postOnce('/v1/consents', { doctorId: IDS.doctorId });
  ok('patient grants consent', grant.status === 201, `status=${grant.status} ${JSON.stringify(grant.data).slice(0, 120)}`);
  const consentId = grant.data?.data?.id;

  // 5. Clinical summary now works, with flags
  const summary = await doctor.get(`/v1/consents/summary/${IDS.patientId}`);
  const flags = summary.data?.data?.flags || [];
  ok('clinical summary after consent', summary.status === 200, `status=${summary.status}`);
  ok('summary flags include penicillin allergy', flags.some((f) => /penicillin/i.test(f.label)), JSON.stringify(flags));

  // 6. Prescribe aspirin → warfarin interaction + safety block (sign-in just happened: step-up is fresh)
  const rx = { patientId: IDS.patientId, medicines: [{ name: 'Aspirin 75mg', dose: '75mg', frequency: 'OD', duration: '30d' }] };
  const rx1 = await doctor.postOnce('/v1/prescriptions', rx);
  ok('prescription blocked by drug-safety (warfarin+aspirin)',
    rx1.status === 409 && rx1.data.code === 'SAFETY_WARNINGS', `status=${rx1.status} ${JSON.stringify(rx1.data).slice(0, 160)}`);
  const rx2 = await doctor.postOnce('/v1/prescriptions', { ...rx, overrideReason: 'Benefit outweighs the bleeding risk; INR monitored weekly' });
  ok('prescription with a recorded override reason', rx2.status === 201, `status=${rx2.status} ${JSON.stringify(rx2.data).slice(0, 160)}`);

  // 7. Patient rates the completed appointment
  const rate = await patient.post('/v1/ratings', { appointmentId: IDS.appointmentId, stars: 5, review: 'Excellent care' });
  ok('patient rates completed appointment', rate.status === 201 || rate.status === 409, `status=${rate.status}`);
  const docRating = await browser().get(`/v1/ratings/doctor/${IDS.doctorId}`);
  ok('doctor public rating aggregate', docRating.status === 200 && docRating.data.data.ratingCount >= 1,
    `status=${docRating.status} count=${docRating.data?.data?.ratingCount}`);

  // 8. Search filters
  const search = await browser().get('/v1/doctors?city=Indore&minRating=4&online=true');
  ok('doctor search with city+rating+online filters',
    search.status === 200 && (search.data.data || []).some((d) => d.id === IDS.doctorId),
    `status=${search.status} n=${search.data?.data?.length}`);

  // 9. Records vault + ABHA link
  const vault = await patient.get('/v1/records');
  ok('patient records vault list', vault.status === 200, `status=${vault.status}`);
  const abha = await patient.post('/v1/patients/me/abha', { abhaId: '12345678901234' });
  ok('ABHA linkage', abha.status === 200, `status=${abha.status} ${JSON.stringify(abha.data).slice(0, 120)}`);

  // 10a. Encrypted file store (live ClamAV): round trip, EICAR refused
  const pdfBytes = Buffer.concat([
    Buffer.from(`%PDF-1.4\n% e2e ${Date.now()}\n`),
    require('node:crypto').randomBytes(4096),
    Buffer.from('\n%%EOF\n'),
  ]);
  const up = await patient.upload('/v1/records', { title: 'E2E upload', category: 'report' }, 'e2e.pdf', pdfBytes, 'application/pdf');
  ok('upload a PDF to my records (scanned by ClamAV, encrypted)', up.status === 201, `status=${up.status} ${JSON.stringify(up.data).slice(0, 160)}`);
  const back = up.data?.data?.id ? await patient.download(`/v1/records/${up.data.data.id}/file`) : { status: 0, body: Buffer.alloc(0), headers: new Headers() };
  ok('download is byte-identical, no-store', back.status === 200 && Buffer.compare(back.body, pdfBytes) === 0 && back.headers.get('cache-control') === 'no-store', `status=${back.status} size=${back.body.length}`);
  const eicar = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';
  const bad = await patient.upload('/v1/records', {}, 'eicar.pdf', Buffer.from(eicar), 'application/pdf');
  ok('EICAR test file refused', bad.status === 415 || bad.status === 422, `status=${bad.status} code=${bad.data.code}`);

  // 10. Patient revokes consent → doctor blocked again
  const revoke = await patient.post(`/v1/consents/${consentId}/revoke`, { reason: 'End-to-end check' });
  ok('patient revokes consent', revoke.status === 200, `status=${revoke.status}`);
  const afterRevoke = await doctor.get(`/v1/consents/summary/${IDS.patientId}`);
  ok('doctor blocked after revoke', afterRevoke.status === 403, `status=${afterRevoke.status}`);

  // 11. Logout revokes the server-side session: the old cookie is useless
  const oldCookies = new Map(patient.jar);
  const logout = await patient.post('/v1/auth/logout');
  ok('logout', logout.status === 200, `status=${logout.status}`);
  const replay = browser();
  for (const [k, v] of oldCookies) replay.jar.set(k, v);
  const afterLogout = await replay.get('/v1/patients/me');
  ok('revoked session rejected after logout', afterLogout.status === 401, `status=${afterLogout.status}`);

  // 12. The compliance report belongs to a signed-in hospital admin
  const compliance = await browser().get('/v1/hospitals/me/compliance');
  ok('compliance report refused anonymously', compliance.status === 401, `status=${compliance.status}`);

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('E2E crashed:', e.message); process.exit(1); });
