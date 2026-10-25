// Imported first by the worker entry (index.ts) so instrumentation is in place before ioredis,
// BullMQ and Prisma load (ES module imports evaluate in order). No-op without an OTLP endpoint.
import { startTracing } from '../platform/tracing.ts';

startTracing('worker');
