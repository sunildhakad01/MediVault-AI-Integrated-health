// npm run legacy:export-fabric — exports everything the retired Hyperledger Fabric
// integration left in the database (brief §3.2, Phase 6.5) before the migration
// 20261006000002_retire_fabric drops it:
//   fabric_pending_queue          every queued ledger write (args may carry identifiers)
//   fabric-anchors.csv            every non-null "fabricTxId" (table, row id, tx id)
//   fabric-identities.csv         users' fabricUserId / fabricMSPID / fabricCertPath
// The CSVs are PHI-adjacent: they stay out of git (archive/legacy-data/.gitignore);
// only manifest.json (row counts + SHA-256) is committed. The export is recorded in
// legacy_exports, which the drop migration checks before it runs.
// Owner connection (MIGRATION_DATABASE_URL); raw SQL, so it works whatever the Prisma
// schema says. Exit 0 = exported (or nothing to export), 2 = could not run.
import 'dotenv/config';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PrismaClient } from '@prisma/client';

const url = process.env.MIGRATION_DATABASE_URL;
if (!url) {
  console.error('legacy:export-fabric needs MIGRATION_DATABASE_URL (the owner connection).');
  process.exit(2);
}
const outArg = process.argv.indexOf('--out');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const day = new Date().toISOString().slice(0, 10);
const outDir = outArg > 0 ? resolve(process.argv[outArg + 1] as string) : join(root, 'archive', 'legacy-data', `fabric-${day}`);

const ANCHOR_TABLES = [
  'appointments',
  'consents',
  'consultation_notes',
  'doctors',
  'lab_reports',
  'medical_records',
  'prescriptions',
] as const;

type Row = Record<string, unknown>;

const cell = (v: unknown): string => {
  if (v === null || v === undefined) return '';
  const s = v instanceof Date ? v.toISOString() : typeof v === 'object' ? JSON.stringify(v) : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const csv = (columns: string[], rows: Row[]) =>
  [columns.join(','), ...rows.map((r) => columns.map((c) => cell(r[c])).join(','))].join('\n') + '\n';

const db = new PrismaClient({ datasourceUrl: url });

async function columnExists(table: string, column: string): Promise<boolean> {
  const r = await db.$queryRaw<Array<{ n: bigint }>>`
    SELECT count(*) AS n FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = ${table} AND column_name = ${column}`;
  return Number(r[0]?.n ?? 0) > 0;
}

try {
  if (!(await columnExists('fabric_pending_queue', 'id'))) {
    console.log('Nothing to export: the Fabric columns are already gone.');
    process.exit(0);
  }
  const files: Array<{ name: string; rows: number; sha256: string }> = [];
  const write = (name: string, body: string, rows: number) => {
    writeFileSync(join(outDir, name), body, { mode: 0o600 });
    files.push({ name, rows, sha256: createHash('sha256').update(body).digest('hex') });
  };
  mkdirSync(outDir, { recursive: true });

  const queue = await db.$queryRawUnsafe<Row[]>(
    `SELECT id, channel, chaincode, "functionName", args, status::text AS status, "retryCount", "lastError",
            "initiatedById", "initiatedByRole", "createdAt", "updatedAt", "lastAttemptedAt"
     FROM fabric_pending_queue ORDER BY "createdAt", id`,
  );
  write(
    'fabric_pending_queue.csv',
    csv(
      ['id', 'channel', 'chaincode', 'functionName', 'args', 'status', 'retryCount', 'lastError',
        'initiatedById', 'initiatedByRole', 'createdAt', 'updatedAt', 'lastAttemptedAt'],
      queue,
    ),
    queue.length,
  );

  const anchors: Row[] = [];
  for (const table of ANCHOR_TABLES) {
    if (!(await columnExists(table, 'fabricTxId'))) continue;
    const rows = await db.$queryRawUnsafe<Row[]>(
      `SELECT '${table}' AS "table", id::text AS id, "fabricTxId" FROM "${table}" WHERE "fabricTxId" IS NOT NULL ORDER BY id`,
    );
    anchors.push(...rows);
  }
  write('fabric-anchors.csv', csv(['table', 'id', 'fabricTxId'], anchors), anchors.length);

  const identities = (await columnExists('users', 'fabricUserId'))
    ? await db.$queryRawUnsafe<Row[]>(
        `SELECT "userId", "fabricUserId", "fabricMSPID", "fabricCertPath" FROM users
         WHERE "fabricUserId" IS NOT NULL OR "fabricMSPID" IS NOT NULL OR "fabricCertPath" IS NOT NULL ORDER BY "userId"`,
      )
    : [];
  write('fabric-identities.csv', csv(['userId', 'fabricUserId', 'fabricMSPID', 'fabricCertPath'], identities), identities.length);

  const total = queue.length + anchors.length + identities.length;
  const manifest = {
    export: 'fabric',
    exportedAt: new Date().toISOString(),
    note: 'Retired Hyperledger Fabric data (brief §3.2). CSVs are not committed; keep them with the database backups.',
    rowCount: total,
    files,
  };
  const manifestBody = JSON.stringify(manifest, null, 2) + '\n';
  writeFileSync(join(outDir, 'manifest.json'), manifestBody);
  const digest = createHash('sha256').update(manifestBody).digest('hex');
  await db.$executeRaw`
    INSERT INTO legacy_exports (name, "rowCount", sha256, location)
    VALUES ('fabric', ${total}, ${digest}, ${outDir})
    ON CONFLICT (name) DO UPDATE SET "exportedAt" = now(), "rowCount" = EXCLUDED."rowCount",
      sha256 = EXCLUDED.sha256, location = EXCLUDED.location`;
  for (const f of files) console.log(`${f.name}: ${f.rows} row(s)`);
  console.log(`Exported ${total} row(s) to ${outDir} (manifest sha256 ${digest}).`);
} catch (err) {
  console.error(`legacy:export-fabric failed: ${(err as Error).message}`);
  process.exitCode = 2;
} finally {
  await db.$disconnect();
}
