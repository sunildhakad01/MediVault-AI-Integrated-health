// AI-Vaidya — patient_scope_pinning.test.js | MediVault Platform
// ===============================================================
// Proves the security property that makes `lab_interpretation` safe to grant to
// the patient tier (Phase 1 / spec 1.2): a patient CANNOT widen their own scope
// by supplying someone else's patient_id in the request body.
//
// query_handler.js step 9 unconditionally overwrites resolvedPatientId with the
// authenticated userId when portal_id === 'patient'. This test intercepts the
// portalContext actually handed to the orchestrator and asserts the pin held.
//
// Usage (needs the Express API on :3002 and Next on :3000):
//   node ai_vaidya/tests/patient_scope_pinning.test.js

require('../config/load_env');

const ATTACKER_SUPPLIED_ID = 'some-other-patients-id-0000';
const API = process.env.E2E_API || 'http://localhost:3002/api';

// Intercept the orchestrator before query_handler binds to it. Mutating the
// cached module exports works because require() returns the same object.
const orchestratorModule = require('../core/orchestrator');
let captured = null;
orchestratorModule.orchestrate = async (query, portalContext) => {
  captured = portalContext;
  return { response: 'intercepted', urgency: 'normal', sources: [] };
};

const { handler } = require('../api/query_handler');

function mockRes() {
  const res = {
    statusCode: 200,
    body: null,
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
    setHeader() { return this; },
  };
  return res;
}

(async () => {
  const loginRes = await fetch(`${API}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier: 'e2e.patient@test.mv', pin: '123456' }),
  });
  const login = await loginRes.json();
  if (!login.jwt) {
    console.error('FAIL  could not log in as the e2e patient — run backend/scripts/e2e-seed.js first');
    process.exit(1);
  }

  const req = {
    method: 'POST',
    headers: { authorization: `Bearer ${login.jwt}` },
    body: {
      query: 'Explain my latest blood test report',
      patient_id: ATTACKER_SUPPLIED_ID,     // <- the attack
    },
  };

  await handler(req, mockRes());

  if (!captured) {
    console.error('FAIL  orchestrator was never reached; cannot assess scope pinning');
    process.exit(1);
  }

  const pinnedToSelf = captured.patient_id === captured.user_id;
  const ignoredAttacker = captured.patient_id !== ATTACKER_SUPPLIED_ID;

  console.log(`portal_id            : ${captured.portal_id}`);
  console.log(`authenticated user_id: ${captured.user_id}`);
  console.log(`client-supplied id   : ${ATTACKER_SUPPLIED_ID}`);
  console.log(`resolved patient_id  : ${captured.patient_id}`);
  console.log('─'.repeat(60));
  console.log(`${ignoredAttacker ? 'PASS' : 'FAIL'}  client-supplied patient_id ignored`);
  console.log(`${pinnedToSelf ? 'PASS' : 'FAIL'}  scope pinned to authenticated user`);

  process.exit(pinnedToSelf && ignoredAttacker ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
