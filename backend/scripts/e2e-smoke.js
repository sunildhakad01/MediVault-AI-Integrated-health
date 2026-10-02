/* E2E pass against the live backend on :3002. Prints PASS/FAIL per step. */
const axios = require('axios');
const API = 'http://localhost:3002/api';

const IDS = {
  patientId: process.argv[2], doctorId: process.argv[3], appointmentId: process.argv[4],
};

let passed = 0, failed = 0;
const ok = (name, cond, detail = '') => {
  if (cond) { passed++; console.log(`PASS  ${name}`); }
  else { failed++; console.log(`FAIL  ${name} ${detail}`); }
};

const post = (url, body, token) =>
  axios.post(API + url, body, { headers: token ? { Authorization: `Bearer ${token}` } : {}, validateStatus: () => true });
const get = (url, token) =>
  axios.get(API + url, { headers: token ? { Authorization: `Bearer ${token}` } : {}, validateStatus: () => true });
const put = (url, body, token) =>
  axios.put(API + url, body, { headers: token ? { Authorization: `Bearer ${token}` } : {}, validateStatus: () => true });

(async () => {
  // 1. Logins
  const pLogin = await post('/auth/login', { identifier: 'e2e.patient@test.mv', pin: '123456' });
  ok('patient login', pLogin.status === 200 && pLogin.data.jwt, `status=${pLogin.status}`);
  const pTok = pLogin.data.jwt;

  const dLogin = await post('/auth/login', { identifier: 'e2e.doctor@test.mv', pin: '123456' });
  ok('doctor login', dLogin.status === 200 && dLogin.data.jwt, `status=${dLogin.status}`);
  const dTok = dLogin.data.jwt;

  // 2. Doctor blocked without consent
  const noConsent = await get(`/consents/summary/${IDS.patientId}`, dTok);
  ok('doctor blocked without consent (CONSENT_REQUIRED)',
    noConsent.status === 403 && noConsent.data.code === 'CONSENT_REQUIRED', `status=${noConsent.status}`);

  // 3. Lab reports PHI gate also blocked
  const labBlocked = await get(`/lab/reports/patient/${IDS.patientId}`, dTok);
  ok('lab reports gated without consent', labBlocked.status === 403, `status=${labBlocked.status}`);

  // 4. Patient grants consent
  const grant = await post('/consents', { doctorId: IDS.doctorId }, pTok);
  ok('patient grants consent', grant.status === 201, `status=${grant.status} ${JSON.stringify(grant.data).slice(0, 120)}`);
  const consentId = grant.data?.data?.id;

  // 5. Clinical summary now works, with flags
  const summary = await get(`/consents/summary/${IDS.patientId}`, dTok);
  const flags = summary.data?.data?.flags || [];
  ok('clinical summary after consent', summary.status === 200, `status=${summary.status}`);
  ok('summary flags include penicillin allergy', flags.some(f => /penicillin/i.test(f.label)), JSON.stringify(flags));

  // 6. Prescribe aspirin → warfarin interaction + safety block
  const rx1 = await post('/prescriptions', {
    patientId: IDS.patientId,
    medicines: [{ name: 'Aspirin 75mg', dose: '75mg', frequency: 'OD', duration: '30d' }],
  }, dTok);
  ok('prescription blocked by drug-safety (warfarin+aspirin)',
    rx1.status === 409 && rx1.data.code === 'SAFETY_WARNINGS', `status=${rx1.status} ${JSON.stringify(rx1.data).slice(0, 160)}`);

  // 7. Doctor overrides explicitly
  const rx2 = await post('/prescriptions', {
    patientId: IDS.patientId,
    medicines: [{ name: 'Aspirin 75mg', dose: '75mg', frequency: 'OD', duration: '30d' }],
    overrideSafetyWarnings: true,
  }, dTok);
  ok('prescription with explicit override', rx2.status === 201, `status=${rx2.status} ${JSON.stringify(rx2.data).slice(0, 160)}`);

  // 8. Patient rates the completed appointment
  const rate = await post('/ratings', { appointmentId: IDS.appointmentId, stars: 5, review: 'Excellent care' }, pTok);
  ok('patient rates completed appointment', rate.status === 201 || rate.status === 409, `status=${rate.status}`);

  const docRating = await get(`/ratings/doctor/${IDS.doctorId}`);
  ok('doctor public rating aggregate', docRating.status === 200 && docRating.data.data.ratingCount >= 1,
    `status=${docRating.status} count=${docRating.data?.data?.ratingCount}`);

  // 9. Search filters
  const search = await get('/doctor/search/available?city=Indore&minRating=4&consultationType=online');
  ok('doctor search with city+rating+online filters',
    search.status === 200 && (search.data.data || []).some(d => d.id === IDS.doctorId),
    `status=${search.status} n=${search.data?.data?.length}`);

  // 10. Records vault (list; upload needs live Pinata)
  const vault = await get('/records', pTok);
  ok('patient records vault list', vault.status === 200, `status=${vault.status}`);

  // 11. ABHA link
  const abha = await post('/patient/abha/link', { abhaId: '12345678901234' }, pTok);
  ok('ABHA linkage', abha.status === 200, `status=${abha.status} ${JSON.stringify(abha.data).slice(0, 120)}`);

  // 12. Patient revokes consent → doctor blocked again
  const revoke = await put(`/consents/${consentId}/revoke`, {}, pTok);
  ok('patient revokes consent', revoke.status === 200, `status=${revoke.status}`);
  const afterRevoke = await get(`/consents/summary/${IDS.patientId}`, dTok);
  ok('doctor blocked after revoke', afterRevoke.status === 403, `status=${afterRevoke.status}`);

  // 13. Logout revokes token
  const logout = await post('/auth/logout', {}, pTok);
  ok('logout', logout.status === 200, `status=${logout.status}`);
  const afterLogout = await get('/patient/profile', pTok);
  ok('revoked token rejected after logout', afterLogout.status === 401, `status=${afterLogout.status}`);

  // 14. Compliance report is tenant-scoped since Phase 0 (B-03): anonymous callers are refused
  const compliance = await get(`/hospital/any/compliance`);
  ok('compliance report refused anonymously', compliance.status === 401, `status=${compliance.status}`);

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('E2E crashed:', e.message); process.exit(1); });
