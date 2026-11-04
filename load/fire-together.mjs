// Contention runner (brief §0.2 V6, Phase 13): every prepared request is sent at the same moment,
// one per virtual user, spread over the API replicas. The driver (backend/scripts/v6-contention.mts)
// writes the requests and afterwards checks the database for the truth (exactly one booking per
// slot, one admission per bed, one settlement, one prescription).
//   k6 run -e REQUESTS=/data/requests.json -e SCENARIO=bookings load/fire-together.mjs
import http from 'k6/http';
import { Counter } from 'k6/metrics';

const requests = JSON.parse(open(__ENV.REQUESTS || '/data/requests.json'));
const SCENARIO = __ENV.SCENARIO || 'contention';

export const options = {
  scenarios: {
    together: {
      executor: 'per-vu-iterations',
      vus: requests.length,
      iterations: 1,
      maxDuration: '2m',
    },
  },
  thresholds: { server_errors: ['count==0'] },
  // Every VU starts at once; nothing else to set up.
  setupTimeout: '10s',
};

export const statuses = new Counter('statuses');
export const serverErrors = new Counter('server_errors');

export default function () {
  const r = requests[__VU - 1];
  const res = http.request(r.method, r.url, r.body === undefined ? null : JSON.stringify(r.body), {
    headers: { 'content-type': 'application/json', ...r.headers },
    tags: { scenario: SCENARIO, kind: r.kind || 'request' },
    timeout: '60s',
  });
  const replayed = res.headers['Idempotent-Replayed'] === 'true';
  statuses.add(1);
  if (res.status >= 500 || res.status === 0) serverErrors.add(1);
  let code = '';
  let outcome = '';
  try {
    const b = res.json();
    code = b?.error?.code ?? '';
    outcome = b?.data?.outcome ?? '';
  } catch (_err) {
    code = 'NOT_JSON'; // reported as such; the driver decides
  }
  // One line per request for the driver: index, status, replayed, error code, webhook outcome.
  console.log(`RESULT ${__VU - 1} ${res.status} ${replayed} ${code || '-'} ${outcome || '-'}`);
}
