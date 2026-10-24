// Model-provider stub for load tests (Gate 11 AI burst, brief Phase 11.14). The AI service in
// the test stack points its Gemini, Groq and embedding base URLs here, holds no real provider
// key, and so never spends quota or sends anything outside the machine.
//
//   node load/llm-stub.mjs                  (port 8090; compose.test.yml runs it as llm-stub)
//
// Modes (POST /__mode {"mode": "...", "minMs": n, "maxMs": n}):
//   ok    answers after a random latency in [minMs, maxMs] (default 300–2500 ms)
//   slow  answers only after 30 s — longer than the service's deadline
//   llm_down  the models answer 503 at once, the embedder still answers (degraded mode)
//   down      everything answers 503 at once
// GET /__stats → requests per endpoint since the last mode change.
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';

const PORT = Number(process.env.PORT || 8090);
let mode = { mode: 'ok', minMs: 300, maxMs: 2500 };
let stats = {};

const json = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};
// The response's 'close' (sent, or the caller gave up) ends the wait; the request's 'close'
// fires as soon as its body is read, so it cannot be used here.
const wait = (ms, res) =>
  new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    res.on('close', () => {
      clearTimeout(t);
      resolve();
    });
  });
const latency = () =>
  mode.mode === 'slow' ? 30_000 : mode.minMs + Math.random() * Math.max(0, mode.maxMs - mode.minMs);

/** A deterministic unit vector from the text, so the same text always embeds alike. */
function embed(text, dim = 384) {
  const v = [];
  let seed = createHash('sha256').update(text).digest();
  while (v.length < dim) {
    for (const b of seed) v.push(b / 255 - 0.5);
    seed = createHash('sha256').update(seed).digest();
  }
  const out = v.slice(0, dim);
  const norm = Math.hypot(...out) || 1;
  return out.map((x) => x / norm);
}

const CLASSIFICATION = {
  intent: 'general_health',
  confidence: 0.9,
  urgency: 'normal',
  needs_patient_records: false,
  entities: [],
};
const ANSWER =
  'Rest, drink plenty of fluids and watch for warning signs such as persistent vomiting or bleeding. ' +
  'See a doctor if the fever lasts more than three days.';

const server = createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', async () => {
    const raw = Buffer.concat(chunks).toString('utf8');
    const url = new URL(req.url ?? '/', 'http://stub');
    if (url.pathname === '/__mode' && req.method === 'POST') {
      mode = { mode: 'ok', minMs: 300, maxMs: 2500, ...JSON.parse(raw || '{}') };
      stats = {};
      return json(res, 200, mode);
    }
    if (url.pathname === '/__stats') return json(res, 200, { mode, stats });
    if (url.pathname === '/health') return json(res, 200, { ok: true });

    const kind = url.pathname === '/embed' ? 'embed' : url.pathname.includes('/openai/') ? 'groq' : 'gemini';
    stats[kind] = (stats[kind] ?? 0) + 1;
    if (mode.mode === 'down' || (mode.mode === 'llm_down' && kind !== 'embed'))
      return json(res, 503, { error: { message: 'stub: provider down' } });
    if (kind === 'embed') {
      const body = JSON.parse(raw || '{}');
      const texts = Array.isArray(body.texts) ? body.texts : [body.text ?? ''];
      return json(res, 200, { embeddings: texts.map((t) => embed(String(t))) });
    }
    await wait(latency(), res);
    if (res.destroyed) return undefined;
    if (kind === 'groq') {
      const body = JSON.parse(raw || '{}');
      const classify = body.response_format?.type === 'json_object';
      return json(res, 200, {
        usage: { prompt_tokens: 220, completion_tokens: 40 },
        choices: [{ message: { content: classify ? JSON.stringify(CLASSIFICATION) : ANSWER } }],
      });
    }
    return json(res, 200, {
      usageMetadata: { promptTokenCount: 900, candidatesTokenCount: 120 },
      candidates: [{ content: { parts: [{ text: ANSWER }] } }],
    });
  });
});
server.listen(PORT, '0.0.0.0', () => console.log(`[llm-stub] listening on ${PORT}`));
