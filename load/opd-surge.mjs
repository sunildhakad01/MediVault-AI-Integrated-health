// V7 "OPD surge" (brief §0.2 V7, §6 Phase 13; Audit §13.3): receptionists booking, nurses reading,
// doctors on their lists with encounter autosaves, administrators, patients — ramped together,
// then held. The driver (backend/scripts/v7-opd-surge.mts) writes /data/users.json (sessions and
// ids for a synthetic hospital) and reads the summary this script writes.
//   k6 run -e USERS=/data/users.json -e SCALE=1 -e RAMP=15m -e HOLD=20m load/opd-surge.mjs
// Each VU is one person with think time between actions, and its own client address
// (X-Forwarded-For, trusted from the private network), as each device would have.
import http from 'k6/http';
import exec from 'k6/execution';
import { check, sleep } from 'k6';
import { Counter } from 'k6/metrics';
import { SharedArray } from 'k6/data';

// One copy for all VUs: 1,050 private copies of the sessions ran k6 out of memory.
const USERS = __ENV.USERS || '/data/users.json';
const list = (key) => new SharedArray(key, () => JSON.parse(open(USERS))[key]);
const U = {
  apis: list('apis'),
  patientIds: list('patientIds'),
  doctorIds: list('doctorIds'),
  receptionists: list('receptionists'),
  nurses: list('nurses'),
  admins: list('admins'),
  patients: list('patients'),
  doctors: list('doctors'),
};
const SCALE = Number(__ENV.SCALE || 1);
const RAMP = __ENV.RAMP || '15m';
const HOLD = __ENV.HOLD || '20m';
// The brief's mix at SCALE=1.
const MIX = { receptionist: 100, nurse: 300, doctor: 100, admin: 50, patient: 500 };

const vus = (role) => Math.max(1, Math.round(MIX[role] * SCALE));
const scenario = (role) => ({
  executor: 'ramping-vus',
  exec: role,
  startVUs: 0,
  stages: [
    { duration: RAMP, target: vus(role) },
    { duration: HOLD, target: vus(role) },
  ],
  gracefulRampDown: '30s',
  gracefulStop: '30s',
  tags: { role },
});

export const options = {
  scenarios: Object.fromEntries(Object.keys(MIX).map((r) => [r, scenario(r)])),
  // V7 targets: p95 read ≤ 1 s, p95 write ≤ 2.5 s, errors < 0.1 % (expected refusals excluded).
  thresholds: {
    'http_req_duration{kind:read}': ['p(95)<1000'],
    'http_req_duration{kind:write}': ['p(95)<2500'],
    http_req_failed: ['rate<0.001'],
  },
  summaryTrendStats: ['avg', 'p(50)', 'p(95)', 'p(99)', 'max', 'count'],
  discardResponseBodies: true, // bodies are read only where a request asks for them
  setupTimeout: '60s',
};

// A slot someone else just took is an answer, not an error (V6 covers contention itself).
http.setResponseCallback(http.expectedStatuses({ min: 200, max: 299 }, 409));
const conflicts = new Counter('expected_conflicts');
const limited = new Counter('status_429');
const serverErrors = new Counter('status_5xx');

const pick = (a) => a[Math.floor(Math.random() * a.length)];
const think = () => sleep(2 + Math.random() * 4);
const base = () => U.apis[exec.vu.idInTest % U.apis.length];
const ip = () => `10.${(exec.vu.idInTest >> 16) & 255}.${(exec.vu.idInTest >> 8) & 255}.${exec.vu.idInTest & 255}`;
const me = (list) => list[exec.vu.idInTest % list.length];

function req(s, method, path, kind, name, body, wantBody = false) {
  const res = http.request(method, `${base()}${path}`, body === undefined ? null : JSON.stringify(body), {
    headers: {
      'content-type': 'application/json',
      Cookie: s.cookie,
      'X-CSRF-Token': s.csrf,
      'X-Forwarded-For': ip(),
      ...(method !== 'GET' && { 'Idempotency-Key': `${exec.vu.idInTest}-${exec.scenario.iterationInTest}-${name}-${Math.random()}` }),
    },
    tags: { kind, name },
    timeout: '30s',
    ...(wantBody && { responseType: 'text' }),
  });
  if (res.status === 409) conflicts.add(1, { name });
  if (res.status === 429) limited.add(1, { name });
  if (res.status >= 500 || res.status === 0) serverErrors.add(1, { name });
  check(res, { [`${name} ok`]: (r) => (r.status >= 200 && r.status < 300) || r.status === 409 });
  return res;
}

// The date in India, `offset` days from now (k6's engine has no locale data: toLocaleDateString would
// give 11/04/2026, which the API refuses).
const IST_MS = 5.5 * 3_600_000;
const day = (offset) => new Date(Date.now() + IST_MS + offset * 86_400_000).toISOString().slice(0, 10);

export function receptionist() {
  const s = me(U.receptionists);
  if (Math.random() < 0.3) {
    // A walk-in at a random minute in the next month (a taken minute answers 409).
    const time = `${String(8 + Math.floor(Math.random() * 12)).padStart(2, '0')}:${String(Math.floor(Math.random() * 60)).padStart(2, '0')}`;
    req(s, 'POST', '/api/v1/hospitals/me/appointments/walk-in', 'write', 'walk-in', {
      patientId: pick(U.patientIds),
      doctorId: pick(U.doctorIds),
      date: day(1 + Math.floor(Math.random() * 30)),
      time,
      reason: 'Walk-in (V7 synthetic)',
    });
  } else {
    req(s, 'GET', `/api/v1/hospitals/me/appointments?date=${day(0)}&limit=50`, 'read', 'reception-list');
  }
  think();
}

export function nurse() {
  const s = me(U.nurses);
  const patientId = pick(U.patientIds);
  req(s, 'GET', `/api/v1/patients/${patientId}/banner/`, 'read', 'banner');
  req(s, 'GET', `/api/v1/vitals/patients/${patientId}`, 'read', 'vitals-read');
  think();
}

export function doctor() {
  const d = me(U.doctors);
  if (Math.random() < 0.5) {
    req(d, 'GET', '/api/v1/encounters/mine?limit=20', 'read', 'my-encounters');
    req(d, 'GET', `/api/v1/appointments/doctor/${d.doctorId}?limit=50`, 'read', 'my-appointments');
  } else {
    // Autosave: read the encounter (its version), then save the working copy.
    const id = pick(d.encounterIds);
    const got = req(d, 'GET', `/api/v1/encounters/${id}`, 'read', 'encounter', undefined, true);
    const version = got.status === 200 ? got.json('data.version') : null;
    if (version)
      req(d, 'PUT', `/api/v1/encounters/${id}/draft`, 'write', 'autosave', {
        version,
        values: { 'core.chiefComplaint': `Fever and cough, day ${1 + Math.floor(Math.random() * 7)} (V7 synthetic)` },
      });
  }
  think();
}

export function admin() {
  const s = me(U.admins);
  req(s, 'GET', '/api/v1/hospitals/me/doctors?limit=50', 'read', 'admin-doctors');
  req(s, 'GET', `/api/v1/hospitals/me/appointments?date=${day(0)}&limit=50`, 'read', 'admin-appointments');
  think();
}

export function patient() {
  const s = me(U.patients);
  const r = Math.random();
  if (r < 0.4) req(s, 'GET', '/api/v1/appointments/mine?limit=20', 'read', 'my-appointments');
  else if (r < 0.7) req(s, 'GET', '/api/v1/records/?limit=20', 'read', 'my-records');
  else if (r < 0.9) req(s, 'GET', '/api/v1/doctors?specialization=General%20Medicine&limit=20', 'read', 'find-doctor');
  else {
    // Book a slot: free slots first, then the booking (a slot taken meanwhile answers 409).
    const doctorId = pick(U.doctorIds);
    const date = day(1 + Math.floor(Math.random() * 30));
    const slots = req(s, 'GET', `/api/v1/availability/${doctorId}/slots?date=${date}`, 'read', 'slots', undefined, true);
    const free = slots.status === 200 ? slots.json('data.slots') || [] : [];
    if (free.length)
      req(s, 'POST', '/api/v1/appointments', 'write', 'book', {
        doctorId,
        date,
        slotStart: pick(free).slotStart,
        reason: 'Follow-up (V7 synthetic)',
        consultationType: 'in_person',
        consentToClinician: true,
      });
  }
  think();
}

export function handleSummary(data) {
  return { '/data/summary.json': JSON.stringify(data) };
}
