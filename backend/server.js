require('dotenv').config();
const { loadConfig } = require('./src/platform/config/index.ts');

try {
  loadConfig();
} catch (err) {
  console.error(err.message);
  process.exit(1);
}

// Tracing first, so HTTP, Express, Prisma and ioredis are instrumented as they load (Phase 12.5).
require('./src/platform/tracing.ts').startTracing('api');

const app    = require('./src/app');
const prisma = require('./src/config/prisma');
const { logger } = require('./src/platform/log/logger.ts');
const { markShuttingDown } = require('./src/platform/http/health.ts');
const { closeValkey, valkey } = require('./src/platform/cache/valkey.ts');

const PORT = process.env.PORT || 3002;
// After a stop signal: how long readiness reports 503 before the listener closes (so a load
// balancer stops routing here first), and the hard limit for in-flight work to finish.
const DRAIN_MS = Number(process.env.SHUTDOWN_DRAIN_MS ?? 3_000);
const TIMEOUT_MS = Number(process.env.SHUTDOWN_TIMEOUT_MS ?? 30_000);

async function startServer() {
  try {
    await prisma.$connect();
    logger.info('PostgreSQL connected via Prisma');
    // Connect the session cache now so the first requests can use it.
    valkey();

    // Scheduled jobs (reminders, audit sealing, …) run in the worker process: src/worker/index.ts.

    const server = app.listen(PORT, () => {
      logger.info(`MediVault API Server running on port ${PORT}`);
      logger.info(`Environment: ${process.env.NODE_ENV || 'development'}`);
    });
    // Prometheus metrics on METRICS_PORT: the internal network only, never published (Phase 12.2).
    require('./src/platform/metrics.ts').startMetricsServer();

    // Telemedicine WebRTC signaling (Socket.IO on the same HTTP server)
    let telemed = null;
    try {
      const { initTelemedicine } = require('./src/modules/telemed/signaling.ts');
      telemed = await initTelemedicine(server);
    } catch (telemedErr) {
      logger.warn(`Telemedicine signaling not started: ${telemedErr.message}`);
    }

    server.on('error', (err) => {
      if (err.code === 'EADDRINUSE') {
        logger.error(`Port ${PORT} already in use. Run: npx kill-port ${PORT}`);
      } else {
        logger.error(`Server error: ${err.message}`);
      }
      process.exit(1);
    });

    // Graceful shutdown (brief Phase 7.6): unready → stop accepting → finish in-flight
    // requests → close sockets → close Valkey → disconnect Prisma.
    let closing = false;
    const shutdown = async (signal) => {
      if (closing) return;
      closing = true;
      logger.info(`${signal}: draining (readiness now fails)`);
      markShuttingDown();
      const force = setTimeout(() => {
        logger.error('Shutdown timed out; exiting with in-flight work unfinished');
        process.exit(1);
      }, TIMEOUT_MS);
      force.unref();
      await new Promise((r) => setTimeout(r, DRAIN_MS));
      // Stops accepting; idle keep-alive connections close, active requests run to completion.
      const httpClosed = new Promise((r) => server.close(r));
      server.closeIdleConnections();
      if (telemed) await telemed.close();
      await httpClosed;
      await closeValkey();
      await prisma.$disconnect();
      logger.info('Shutdown complete');
      process.exit(0);
    };
    process.on('SIGTERM', () => void shutdown('SIGTERM'));
    process.on('SIGINT', () => void shutdown('SIGINT'));
  } catch (error) {
    logger.error(`Failed to start server: ${error.message}`);
    await prisma.$disconnect();
    process.exit(1);
  }
}

startServer();
