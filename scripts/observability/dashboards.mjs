// Generates the provisioned Grafana dashboards (brief Phase 12.3) from the panel lists below:
//   node scripts/observability/dashboards.mjs   → infra/observability/grafana/dashboards/*.json
// Engineering: the service's health. Hospital ops: what hospital administrators and the DPO watch
// (consent, emergency access, prescription safety gates, AI use). Every metric is defined in
// backend/src/platform/metrics.ts or comes from an exporter in compose.observability.yml.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const out = join(dirname(fileURLToPath(import.meta.url)), '../../infra/observability/grafana/dashboards');

/** @typedef {{ title: string, expr: string | string[], unit?: string, kind?: 'timeseries' | 'stat', legend?: string, thresholds?: number[] }} Panel */

/** @param {string} uid @param {string} title @param {string} description @param {Array<{ row: string, panels: Panel[] }>} rows */
function dashboard(uid, title, description, rows) {
  const panels = [];
  let y = 0;
  let id = 1;
  for (const { row, panels: list } of rows) {
    panels.push({
      type: 'row',
      title: row,
      id: id++,
      collapsed: false,
      gridPos: { h: 1, w: 24, x: 0, y: y++ },
      panels: [],
    });
    list.forEach((p, i) => {
      const w = p.kind === 'stat' ? 6 : 12;
      const perRow = 24 / w;
      const exprs = Array.isArray(p.expr) ? p.expr : [p.expr];
      panels.push({
        id: id++,
        type: p.kind ?? 'timeseries',
        title: p.title,
        datasource: { type: 'prometheus', uid: 'prometheus' },
        gridPos: { h: 8, w, x: (i % perRow) * w, y: y + Math.floor(i / perRow) * 8 },
        targets: exprs.map((expr, j) => ({
          refId: String.fromCharCode(65 + j),
          expr,
          legendFormat: p.legend ?? '__auto',
          datasource: { type: 'prometheus', uid: 'prometheus' },
        })),
        fieldConfig: {
          defaults: {
            unit: p.unit ?? 'short',
            ...(p.thresholds && {
              thresholds: {
                mode: 'absolute',
                steps: [
                  { color: 'green', value: null },
                  ...p.thresholds.map((v, k) => ({ color: k ? 'red' : 'orange', value: v })),
                ],
              },
            }),
          },
          overrides: [],
        },
        options:
          p.kind === 'stat'
            ? { reduceOptions: { calcs: ['lastNotNull'] }, colorMode: 'background' }
            : { legend: { displayMode: 'list', placement: 'bottom' } },
      });
    });
    y += Math.ceil(list.length / (24 / (list[0]?.kind === 'stat' ? 6 : 12))) * 8;
  }
  return {
    uid,
    title,
    description,
    tags: ['medivault'],
    timezone: 'Asia/Kolkata',
    schemaVersion: 39,
    version: 1,
    refresh: '30s',
    time: { from: 'now-6h', to: 'now' },
    panels,
  };
}

const rate5 = (m, by = '') => `sum${by ? ` by (${by})` : ''} (rate(${m}[5m]))`;

const engineering = dashboard(
  'mv-engineering',
  'MediVault — Engineering',
  'Service health: traffic, errors, latency, data safety, background work, dependencies.',
  [
    {
      row: 'Requests',
      panels: [
        {
          title: 'Requests per second by status class',
          expr: `sum by (status_class) (label_replace(rate(mv_http_requests_total[5m]), "status_class", "$1xx", "status", "(\\\\d).."))`,
          unit: 'reqps',
          legend: '{{status_class}}',
        },
        {
          title: '5xx ratio',
          expr: `${rate5('mv_http_requests_total{status=~"5.."}')} / clamp_min(${rate5('mv_http_requests_total')}, 1e-9)`,
          unit: 'percentunit',
          thresholds: [0.005, 0.01],
        },
        {
          title: '5xx ratio at the edge (what users receive)',
          expr: 'sum(rate(caddy_http_request_duration_seconds_count{code=~"5.."}[5m])) / clamp_min(sum(rate(caddy_http_request_duration_seconds_count[5m])), 1e-9)',
          unit: 'percentunit',
          thresholds: [0.005, 0.01],
        },
        {
          title: 'p95 latency by route (top 10)',
          expr: 'topk(10, histogram_quantile(0.95, sum by (le, route) (rate(mv_http_request_duration_seconds_bucket[5m]))))',
          unit: 's',
          legend: '{{route}}',
        },
        {
          title: 'p50 / p95 / p99 latency',
          expr: [50, 95, 99].map(
            (q) => `histogram_quantile(0.${q}, sum by (le) (rate(mv_http_request_duration_seconds_bucket[5m])))`,
          ),
          unit: 's',
        },
      ],
    },
    {
      row: 'Database and cache',
      panels: [
        {
          title: 'Query latency p95 by operation',
          expr: 'histogram_quantile(0.95, sum by (le, operation) (rate(mv_db_query_duration_seconds_bucket[5m])))',
          unit: 's',
          legend: '{{operation}}',
        },
        {
          title: 'Database connections by role and state',
          expr: 'sum by (usename, state) (pg_stat_activity_count{datname="medivault"})',
          legend: '{{usename}} {{state}}',
        },
        { title: 'Valkey memory', expr: 'redis_memory_used_bytes', unit: 'bytes' },
        { title: 'Valkey clients', expr: 'redis_connected_clients' },
      ],
    },
    {
      row: 'Data safety',
      panels: [
        {
          title: 'Newest backup age',
          expr: 'time() - max(mv_backup_last_success_timestamp_seconds)',
          unit: 's',
          kind: 'stat',
          thresholds: [20 * 3600, 26 * 3600],
        },
        {
          title: 'WAL archived (last success, age)',
          expr: 'time() - mv_wal_archive_last_success_timestamp_seconds',
          unit: 's',
          kind: 'stat',
          thresholds: [300, 600],
        },
        {
          title: 'Oldest unsealed audit row',
          expr: 'max by (table) (mv_audit_unsealed_oldest_seconds)',
          unit: 's',
          kind: 'stat',
          thresholds: [30, 60],
        },
        {
          title: 'Audit chains verify',
          expr: 'min by (table) (mv_audit_verify_ok)',
          kind: 'stat',
          legend: '{{table}}',
        },
      ],
    },
    {
      row: 'Background work',
      panels: [
        {
          title: 'Jobs by queue and state',
          expr: 'sum by (queue, state) (mv_queue_jobs)',
          legend: '{{queue}} {{state}}',
        },
        {
          title: 'Oldest waiting job',
          expr: 'max by (queue) (mv_queue_oldest_waiting_seconds)',
          unit: 's',
          legend: '{{queue}}',
        },
        { title: 'Outbox pending', expr: 'mv_outbox_pending' },
        {
          title: 'Dead-letter queue',
          expr: 'sum(mv_queue_jobs{queue="dead-letter"})',
          kind: 'stat',
          thresholds: [1, 1],
        },
      ],
    },
    {
      row: 'Security signals',
      panels: [
        {
          title: 'Failed sign-ins per minute by reason',
          expr: 'sum by (reason) (rate(mv_auth_failures_total[5m])) * 60',
          legend: '{{reason}}',
        },
        {
          title: 'Authorisation denials per minute by code',
          expr: 'sum by (code) (rate(mv_authz_denials_total[5m])) * 60',
          legend: '{{code}}',
        },
        {
          title: 'Upload failures by reason',
          expr: 'sum by (reason) (increase(mv_upload_failures_total[1h]))',
          legend: '{{reason}}',
        },
        {
          title: 'Break-glass sessions opened (24 h)',
          expr: 'sum(increase(mv_break_glass_started_total[24h]))',
          kind: 'stat',
          thresholds: [1, 3],
        },
      ],
    },
    {
      row: 'AI-Vaidya',
      panels: [
        {
          title: 'AI requests by decision',
          expr: 'sum by (decision) (rate(mv_ai_requests_total[5m])) * 60',
          legend: '{{decision}}',
        },
        {
          title: 'AI error and degraded ratio',
          expr: `sum(rate(mv_ai_requests_total{decision=~"ERROR|DEGRADED"}[15m])) / clamp_min(sum(rate(mv_ai_requests_total[15m])), 1e-9)`,
          unit: 'percentunit',
        },
        { title: 'AI tokens per hour', expr: 'sum by (kind) (increase(mv_ai_tokens_total[1h]))', legend: '{{kind}}' },
        {
          title: 'AI cost today (₹, priced models only)',
          expr: 'sum(increase(mv_ai_cost_micro_inr_total[24h])) / 1e6',
          kind: 'stat',
        },
      ],
    },
    {
      row: 'Hosts and edge',
      panels: [
        {
          title: 'Disk used',
          expr: '1 - node_filesystem_avail_bytes{fstype!~"tmpfs|overlay|squashfs"} / node_filesystem_size_bytes{fstype!~"tmpfs|overlay|squashfs"}',
          unit: 'percentunit',
          legend: '{{mountpoint}}',
        },
        {
          title: 'TLS certificate expires in',
          expr: 'probe_ssl_earliest_cert_expiry - time()',
          unit: 's',
          kind: 'stat',
          thresholds: [30 * 86400, 14 * 86400],
        },
        { title: 'ClamAV reachable', expr: 'probe_success{job="clamav"}', kind: 'stat' },
        { title: 'Clock synchronised (NTP)', expr: 'node_timex_sync_status', kind: 'stat' },
      ],
    },
  ],
);

const hospitalOps = dashboard(
  'mv-hospital-ops',
  'MediVault — Hospital operations',
  'Consent, emergency access, prescription safety gates and AI use. Counts only: no patient appears here.',
  [
    {
      row: 'Consent and access',
      panels: [
        { title: 'Consent denials per hour', expr: 'sum(increase(mv_consent_denials_total[1h]))' },
        {
          title: 'Authorisation denials per hour by code',
          expr: 'sum by (code) (increase(mv_authz_denials_total[1h]))',
          legend: '{{code}}',
        },
        {
          title: 'Break-glass sessions (7 days)',
          expr: 'sum(increase(mv_break_glass_started_total[7d]))',
          kind: 'stat',
          thresholds: [1, 5],
        },
        { title: 'Break-glass sessions per day', expr: 'sum(increase(mv_break_glass_started_total[1d]))' },
      ],
    },
    {
      row: 'Prescription safety gates',
      panels: [
        {
          title: 'Gate triggers per hour by rule',
          expr: 'sum by (rule) (increase(mv_rx_gate_total[1h]))',
          legend: '{{rule}}',
        },
        {
          title: 'Override rate by rule (7 days)',
          expr: 'sum by (rule) (increase(mv_rx_gate_total{outcome="overridden"}[7d])) / clamp_min(sum by (rule) (increase(mv_rx_gate_total[7d])), 1)',
          unit: 'percentunit',
          legend: '{{rule}}',
        },
        {
          title: 'Prescriptions blocked (24 h)',
          expr: 'sum(increase(mv_rx_gate_total{outcome="blocked"}[24h]))',
          kind: 'stat',
        },
        { title: 'Overrides (24 h)', expr: 'sum(increase(mv_rx_gate_total{outcome="overridden"}[24h]))', kind: 'stat' },
      ],
    },
    {
      row: 'AI-Vaidya use',
      panels: [
        {
          title: 'Questions per hour by decision',
          expr: 'sum by (decision) (increase(mv_ai_requests_total[1h]))',
          legend: '{{decision}}',
        },
        {
          title: 'Emergency answers (24 h)',
          expr: 'sum(increase(mv_ai_requests_total{decision="EMERGENCY"}[24h]))',
          kind: 'stat',
        },
        {
          title: 'Daily-limit refusals (24 h)',
          expr: 'sum(increase(mv_ai_requests_total{decision="REFUSED",reason="ai_daily_limit"}[24h]))',
          kind: 'stat',
        },
        { title: 'Uploads refused (24 h)', expr: 'sum(increase(mv_upload_failures_total[24h]))', kind: 'stat' },
      ],
    },
  ],
);

mkdirSync(out, { recursive: true });
for (const d of [engineering, hospitalOps]) {
  writeFileSync(join(out, `${d.uid}.json`), `${JSON.stringify(d, null, 2)}\n`);
  console.log(`wrote infra/observability/grafana/dashboards/${d.uid}.json`);
}
