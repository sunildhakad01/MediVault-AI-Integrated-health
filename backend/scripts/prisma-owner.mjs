// Runs a Prisma CLI command with the owner connection (MIGRATION_DATABASE_URL):
// the API itself connects as mv_app, which may not change the schema.
//   node scripts/prisma-owner.mjs migrate deploy
import { spawnSync } from 'node:child_process';
import 'dotenv/config';

const url = process.env.MIGRATION_DATABASE_URL;
if (!url) {
  console.error('MIGRATION_DATABASE_URL is not set (owner connection for schema changes).');
  process.exit(1);
}
const r = spawnSync('npx', ['prisma', ...process.argv.slice(2)], {
  stdio: 'inherit',
  shell: process.platform === 'win32',
  env: { ...process.env, DATABASE_URL: url },
});
process.exit(r.status ?? 1);
