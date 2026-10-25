// Distributed tracing (brief Phase 12.5): OpenTelemetry auto-instrumentation for HTTP, Express,
// Prisma and ioredis, exported over OTLP/HTTP to Tempo. Loaded first (server.js, worker) and only
// when OTEL_EXPORTER_OTLP_ENDPOINT is set. Spans never carry a URL, query string, header or body:
// the exporter drops those attributes (the route template `http.route` stays), and Valkey spans
// carry the command name only, not keys.
import { NodeSDK } from '@opentelemetry/sdk-node';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { ExpressInstrumentation } from '@opentelemetry/instrumentation-express';
import { IORedisInstrumentation } from '@opentelemetry/instrumentation-ioredis';
import { PrismaInstrumentation } from '@prisma/instrumentation';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { ATTR_SERVICE_NAME } from '@opentelemetry/semantic-conventions';
import type { ExportResult } from '@opentelemetry/core';
import type { ReadableSpan, SpanExporter } from '@opentelemetry/sdk-trace-base';

/** Attributes that can carry identifiers: URLs, query strings, headers, peer addresses. */
const DROP =
  /^(url\.(full|path|query)|http\.(url|target|host|client_ip|user_agent)|user_agent\..*|http\.request\.header\..*|http\.response\.header\..*|client\.address|net\.peer\.ip|network\.peer\.address|enduser\..*)$/;

export function sanitizeAttributes(attrs: ReadableSpan['attributes']): ReadableSpan['attributes'] {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(attrs)) if (!DROP.test(k)) out[k] = v;
  return out as ReadableSpan['attributes'];
}

/** Wraps an exporter: every span leaves with identifier-bearing attributes removed. */
export class SanitizingExporter implements SpanExporter {
  private readonly inner: SpanExporter;
  constructor(inner: SpanExporter) {
    this.inner = inner;
  }
  export(spans: ReadableSpan[], done: (r: ExportResult) => void) {
    const clean = spans.map(
      (s) =>
        new Proxy(s, {
          get: (target, prop, recv) => {
            if (prop === 'attributes') return sanitizeAttributes(target.attributes);
            if (prop === 'name') return spanName(target);
            return Reflect.get(target, prop, recv);
          },
        }),
    );
    this.inner.export(clean, done);
  }
  shutdown() {
    return this.inner.shutdown();
  }
  forceFlush() {
    return this.inner.forceFlush?.() ?? Promise.resolve();
  }
}

/** HTTP server spans are named after the route template, never the path as sent. */
function spanName(s: ReadableSpan): string {
  const route = s.attributes['http.route'];
  const method = s.attributes['http.request.method'] ?? s.attributes['http.method'];
  if (typeof route === 'string' && typeof method === 'string') return `${method} ${route}`;
  // Without a template, an HTTP span named like "GET /api/v1/patients/<id>" loses the path.
  if (/^[A-Z]+ \//.test(s.name)) return s.name.split(' ')[0] ?? 'HTTP';
  return s.name;
}

let sdk: NodeSDK | null = null;

export function startTracing(service: string) {
  const endpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
  if (!endpoint || sdk) return;
  sdk = new NodeSDK({
    resource: resourceFromAttributes({ [ATTR_SERVICE_NAME]: service }),
    traceExporter: new SanitizingExporter(new OTLPTraceExporter({ url: `${endpoint.replace(/\/$/, '')}/v1/traces` })),
    instrumentations: [
      new HttpInstrumentation({
        // Health probes are noise.
        ignoreIncomingRequestHook: (req) => (req.url ?? '').startsWith('/health/'),
      }),
      new ExpressInstrumentation(),
      new IORedisInstrumentation({ dbStatementSerializer: (command) => command }),
      new PrismaInstrumentation(),
    ],
  });
  sdk.start();
  const stop = () => void sdk?.shutdown();
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
}
