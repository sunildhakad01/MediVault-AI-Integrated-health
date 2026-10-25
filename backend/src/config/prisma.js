const { PrismaClient } = require('@prisma/client');
const { legacyCompat } = require('../platform/db/legacyCompat.ts');
const { rlsExtension } = require('../platform/db/rls.ts');
const { ambientClient } = require('../platform/db/requestTx.ts');

const globalForPrisma = globalThis;

const base = globalForPrisma.__prisma ?? new PrismaClient({
  log: [
    // Query events feed the latency histogram only; the SQL text is never logged (Phase 12.2).
    { emit: 'event', level: 'query' },
    ...(process.env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error']).map((level) => ({ emit: 'stdout', level })),
  ],
});
if (!globalForPrisma.__prisma) {
  const { dbQueryDuration } = require('../platform/metrics.ts');
  const OPERATIONS = new Set(['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'BEGIN', 'COMMIT', 'ROLLBACK', 'SET', 'WITH']);
  base.$on('query', (e) => {
    const op = String(e.query).trimStart().split(/\s/, 1)[0].toUpperCase();
    dbQueryDuration.observe({ operation: OPERATIONS.has(op) ? op : 'OTHER' }, e.duration / 1000);
  });
}

if (process.env.NODE_ENV !== 'production') {
  globalForPrisma.__prisma = base;
}

// legacyCompat adds the pre-Phase-2 JSON fields the web app still reads (removed in Phase 5).
// rlsExtension adds $withContext(ctx, fn) for row-level-security scoped transactions.
// ambientClient routes every call made inside a request to that request's
// transaction (platform/db/requestTx.ts), so handlers see only RLS-permitted rows.
const extended = base.$extends(legacyCompat).$extends(rlsExtension);

module.exports = ambientClient(extended);
