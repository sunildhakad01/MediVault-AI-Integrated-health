const { PrismaClient } = require('@prisma/client');
const { legacyCompat } = require('../platform/db/legacyCompat.ts');
const { rlsExtension } = require('../platform/db/rls.ts');
const { ambientClient } = require('../platform/db/requestTx.ts');

const globalForPrisma = globalThis;

const base = globalForPrisma.__prisma ?? new PrismaClient({
  log: process.env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'],
});

if (process.env.NODE_ENV !== 'production') {
  globalForPrisma.__prisma = base;
}

// legacyCompat adds the pre-Phase-2 JSON fields the web app still reads (removed in Phase 5).
// rlsExtension adds $withContext(ctx, fn) for row-level-security scoped transactions.
// ambientClient routes every call made inside a request to that request's
// transaction (platform/db/requestTx.ts), so handlers see only RLS-permitted rows.
const extended = base.$extends(legacyCompat).$extends(rlsExtension);

module.exports = ambientClient(extended);
