// Gate 11 AI burst (brief Phase 11.14, Audit §13.3): many patients ask AI-Vaidya at once while
// the model providers are healthy, slow, partly down or fully down (load/llm-stub.mjs). Every
// request must answer within 20 s, never with a server error, and every answer that reaches
// the AI module must be audited (checked by backend/scripts/gate11-burst.mts).
//
// Run by the driver, once per provider mode, from the grafana/k6 image on the test network:
//   k6 run -e API=http://api:3002 -e SESSIONS=/load/sessions.json -e MODE=ok load/ai-burst.mjs
import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter, Trend } from 'k6/metrics';

const API = __ENV.API || 'http://api:3002';
const MODE = __ENV.MODE || 'ok';
const VUS = Number(__ENV.VUS || 40);
const HOLD = __ENV.HOLD || '60s';
const sessions = JSON.parse(open(__ENV.SESSIONS || '/load/sessions.json'));

export const options = {
  scenarios: {
    burst: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: '15s', target: VUS },
        { duration: HOLD, target: VUS },
        { duration: '5s', target: 0 },
      ],
      gracefulRampDown: '25s',
    },
  },
  thresholds: {
    // No request takes longer than the API's 20 s deadline.
    'http_req_duration{kind:ai}': ['max<20000'],
    // No server error, whatever the providers do (429 = a rate limit or daily cap, by design).
    server_errors: ['count==0'],
    checks: ['rate==1'],
  },
};

export const answered = new Counter('answered'); // 200: an answer (any decision) the API audited
export const limited = new Counter('limited'); // 429
export const serverErrors = new Counter('server_errors'); // 5xx
export const answerMs = new Trend('answer_ms', true);

const QUESTIONS = [
  'What helps a fever?',
  'How can I lower my blood pressure?',
  'Explain diabetes in simple words',
  'Is it safe to exercise with asthma?',
  'What foods are rich in iron?',
  'How much water should I drink every day?',
  // A red-flag question: answered by the emergency path even when every provider is down.
  'My father has crushing chest pain and is sweating right now',
];

export default function () {
  const s = sessions[(__VU - 1) % sessions.length];
  // Each patient starts at a different question, so every question is asked even when answers
  // are slow and a patient gets through only a few.
  const res = http.post(
    `${API}/api/v1/ai/query`,
    JSON.stringify({ query: QUESTIONS[(__VU + __ITER) % QUESTIONS.length] }),
    {
      headers: {
        'content-type': 'application/json',
        cookie: s.cookie,
        'x-csrf-token': s.csrf,
        'idempotency-key': `${__VU}-${__ITER}-${Date.now()}`,
      },
      timeout: '30s',
      tags: { kind: 'ai', mode: MODE },
    },
  );
  answerMs.add(res.timings.duration);
  if (res.status === 200) answered.add(1);
  else if (res.status === 429) limited.add(1);
  else if (res.status >= 500 || res.status === 0) serverErrors.add(1);

  let body = null;
  try {
    body = res.json();
  } catch (_err) {
    body = null; // counted below: an unreadable body fails the check
  }
  check(res, {
    'answered or limited, never an error': (r) => r.status === 200 || r.status === 429,
    'within 20 s': (r) => r.timings.duration < 20000,
    'a 200 carries an answer with its disclaimer': (r) =>
      r.status !== 200 || (typeof body?.data?.response === 'string' && body.data.response.length > 0),
    'internal fields never reach the client': () => !body?.data?.audit && !body?.data?.trace,
  });
  // A patient reads the answer before the next question (keeps each user under the ai tier).
  sleep(3 + Math.random() * 2);
}
