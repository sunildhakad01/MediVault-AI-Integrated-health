require('dotenv').config();
const { loadConfig } = require('./src/platform/config/index.ts');

try {
  loadConfig();
} catch (err) {
  console.error(err.message);
  process.exit(1);
}

const app    = require('./src/app');
const prisma = require('./src/config/prisma');
const logger = require('./src/utils/logger.util');

const PORT = process.env.PORT || 3002;

async function startServer() {
  try {
    await prisma.$connect();
    logger.info('PostgreSQL connected via Prisma');
    // Connect the session cache now so the first requests can use it.
    require('./src/platform/cache/valkey.ts').valkey();

    // Start medication reminder cron jobs
    try {
      const { startReminderCron } = require('./src/services/reminder.service');
      startReminderCron();
    } catch (cronErr) {
      logger.warn('Reminder cron not started:', cronErr.message);
    }

    // Start Fabric pending-queue retry worker (30→480s backoff, admin alert on final failure)
    try {
      const { startFabricQueueWorker } = require('./src/services/fabricQueue.service');
      startFabricQueueWorker();
    } catch (queueErr) {
      logger.warn('Fabric queue worker not started:', queueErr.message);
    }

    const server = app.listen(PORT, () => {
      logger.info(`MediVault API Server running on port ${PORT}`);
      logger.info(`Environment: ${process.env.NODE_ENV || 'development'}`);
    });

    // Telemedicine WebRTC signaling (Socket.IO on the same HTTP server)
    try {
      const { initTelemedicine } = require('./src/services/telemedicine.service');
      initTelemedicine(server);
    } catch (telemedErr) {
      logger.warn('Telemedicine signaling not started:', telemedErr.message);
    }

    server.on('error', (err) => {
      if (err.code === 'EADDRINUSE') {
        logger.error(`Port ${PORT} already in use. Run: npx kill-port ${PORT}`);
      } else {
        logger.error('Server error:', err);
      }
      process.exit(1);
    });

    process.on('SIGTERM', async () => {
      await prisma.$disconnect();
      server.close(() => process.exit(0));
    });
  } catch (error) {
    logger.error('Failed to start server:', error);
    await prisma.$disconnect();
    process.exit(1);
  }
}

startServer();
