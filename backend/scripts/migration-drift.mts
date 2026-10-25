// Migration drift check (brief Phase 12.7, ci.yml): a fresh PostgreSQL 17 with every migration
// applied must match prisma/schema.prisma exactly — no change made by `db push`, by hand, or in
// the schema without a migration.
//   node scripts/migration-drift.mts      (Docker needed: Testcontainers)
// Exit 0 = no drift, 1 = drift (the SQL that would reconcile it is printed), 2 = could not run.
import { execFileSync } from 'node:child_process';
import { startTestDb } from '../tests/integration/helpers/db.ts';

const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
let db: Awaited<ReturnType<typeof startTestDb>> | undefined;
let code = 0;
try {
  db = await startTestDb(); // applies every migration with `prisma migrate deploy`
  try {
    execFileSync(
      npx,
      ['prisma', 'migrate', 'diff', '--from-url', db.superUrl, '--to-schema-datamodel', 'prisma/schema.prisma', '--exit-code', '--script'],
      { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', shell: process.platform === 'win32' },
    );
    console.log('migration-drift: the migrated database matches prisma/schema.prisma');
  } catch (err) {
    const e = err as { status?: number; stdout?: string; stderr?: string };
    if (e.status === 2) {
      console.error('::error::the migrated database differs from prisma/schema.prisma. Reconciling SQL:');
      console.error(e.stdout);
      code = 1;
    } else {
      console.error(`migration-drift: prisma migrate diff failed: ${e.stderr ?? err}`);
      code = 2;
    }
  }
} catch (err) {
  console.error(`migration-drift: could not start the database: ${(err as Error).message}`);
  code = 2;
} finally {
  await db?.stop();
}
process.exit(code);
