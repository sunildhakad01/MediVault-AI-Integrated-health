// npm run audit:verify — recomputes the audit hash chains (access_audit,
// admin_audit, ai_audit) and reports the first broken link (brief §6 Phase 4.6).
// Exit code 0 = intact, 1 = tampering detected, 2 = could not run.
// Uses the mv_audit_sealer connection (read access to the audit tables).
import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { AUDIT_TABLES, verifyChain } from '../src/platform/audit/chain.ts';
import { withSystemContext } from '../src/platform/db/system.ts';

const url = process.env.AUDIT_SEALER_DATABASE_URL ?? process.env.MIGRATION_DATABASE_URL;
if (!url) {
  console.error('audit:verify needs AUDIT_SEALER_DATABASE_URL (or MIGRATION_DATABASE_URL).');
  process.exit(2);
}
const db = new PrismaClient({ datasourceUrl: url });

try {
  let broken = false;
  for (const table of AUDIT_TABLES) {
    const result = await withSystemContext(db, 'audit.verify', (tx) => verifyChain(tx, table), 600_000);
    const unsealed = await withSystemContext(db, 'audit.verify', (tx) =>
      tx.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM "${table}" WHERE "sealedAt" IS NULL`),
    );
    if (result.ok) {
      console.log(`${table}: OK — ${result.checked} sealed rows verified, ${unsealed[0]?.n ?? 0} awaiting sealing`);
    } else {
      broken = true;
      console.log(`${table}: BROKEN at seq ${result.brokenAtSeq} — ${result.reason} (${result.checked} rows verified before it)`);
    }
  }
  process.exitCode = broken ? 1 : 0;
} catch (err) {
  console.error(`audit:verify could not run: ${(err as Error).message}`);
  process.exitCode = 2;
} finally {
  await db.$disconnect();
}
