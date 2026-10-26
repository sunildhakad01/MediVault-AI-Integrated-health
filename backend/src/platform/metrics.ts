// Prometheus metrics (brief Phase 12.2). One registry per process (api, worker); served on
// METRICS_PORT — inside the container network only, never published or proxied. Labels are
// bounded and never identify a person: route templates, status codes, error codes, rule names,
// queue and table names.
import { createServer, type Server } from 'node:http';
import { Counter, Gauge, Histogram, Registry, collectDefaultMetrics } from 'prom-client';
import { logger } from './log/logger.ts';

export const registry = new Registry();
collectDefaultMetrics({ register: registry, prefix: 'mv_process_' });

const counter = (name: string, help: string, labelNames: string[] = []) =>
  new Counter({ name, help, labelNames, registers: [registry] });

// ── HTTP (RED) ────────────────────────────────────────────────────────────────
export const httpRequests = counter('mv_http_requests_total', 'HTTP requests by route template and status', [
  'method',
  'route',
  'status',
]);
export const httpDuration = new Histogram({
  name: 'mv_http_request_duration_seconds',
  help: 'HTTP request duration by route template',
  labelNames: ['method', 'route'],
  buckets: [0.025, 0.05, 0.1, 0.25, 0.5, 1, 2, 2.5, 5, 10, 20],
  registers: [registry],
});

// ── Database ─────────────────────────────────────────────────────────────────
export const dbQueryDuration = new Histogram({
  name: 'mv_db_query_duration_seconds',
  help: 'Database query duration as Prisma reports it, by operation (SELECT / INSERT / …)',
  labelNames: ['operation'],
  buckets: [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5],
  registers: [registry],
});

// ── Security and safety signals ──────────────────────────────────────────────
export const authFailures = counter('mv_auth_failures_total', 'Failed sign-ins', ['reason']);
export const authzDenials = counter('mv_authz_denials_total', 'Requests the policy engine refused', ['code']);
export const consentDenials = counter('mv_consent_denials_total', 'Requests refused for lack of consent');
export const breakGlassStarted = counter('mv_break_glass_started_total', 'Emergency (break-glass) sessions opened');
export const uploadFailures = counter('mv_upload_failures_total', 'Uploads refused', ['reason']);
export const rxGate = counter(
  'mv_rx_gate_total',
  'Prescription safety-gate findings by rule and outcome (blocked, warned, overridden)',
  ['rule', 'outcome'],
);

// ── AI-Vaidya ────────────────────────────────────────────────────────────────
export const aiRequests = counter('mv_ai_requests_total', 'AI-Vaidya requests by audited decision', [
  'decision',
  'reason',
]);
export const aiTokens = counter('mv_ai_tokens_total', 'Model tokens reported by the providers', ['kind']);
export const aiCostMicroInr = counter('mv_ai_cost_micro_inr_total', 'Priced model cost (micro-rupees)');

/** A gauge whose value is read when Prometheus scrapes (worker: queues, outbox, audit, WAL). */
export function scrapedGauge(
  name: string,
  help: string,
  labelNames: string[],
  read: (set: (labels: Record<string, string>, value: number) => void) => Promise<void>,
) {
  let collected = false;
  const gauge = new Gauge({
    name,
    help,
    labelNames,
    registers: [registry],
    async collect() {
      this.reset();
      collected = false;
      try {
        await read((labels, value) => {
          collected = true;
          this.set(labels, value);
        });
      } catch (err) {
        // A failed read leaves the gauge empty: the absence alerts, a stale value would not.
        logger.warn(`metric ${name} not collected`, { err });
      }
    },
  });
  // prom-client exports 0 for a label-less gauge with no value; a failed read must export nothing
  // (a 0 between two real values reads as a counter reset, and increase() as a jump).
  const get = gauge.get.bind(gauge);
  gauge.get = async () => {
    const m = await get();
    return collected ? m : { ...m, values: [] };
  };
  return gauge;
}

/** Serves /metrics on `port` (METRICS_PORT); nothing else answers there. */
export function startMetricsServer(
  port: number | undefined = Number(process.env.METRICS_PORT) || undefined,
): Server | null {
  if (port === undefined) return null; // 0 = any free port (tests)
  const server = createServer((req, res) => {
    if (req.url !== '/metrics') {
      res.writeHead(404).end();
      return;
    }
    registry.metrics().then(
      (body) => {
        res.writeHead(200, { 'content-type': registry.contentType });
        res.end(body);
      },
      (err: Error) => {
        logger.error('metrics not served', { err });
        res.writeHead(500).end();
      },
    );
  });
  server.listen(port, '0.0.0.0', () => logger.info(`metrics on :${port}/metrics`));
  return server;
}
