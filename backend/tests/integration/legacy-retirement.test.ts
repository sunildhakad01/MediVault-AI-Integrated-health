// Phase 6.1 / 6.5: the two destructive migrations refuse to run until the legacy data is
// exported, and the IPFS re-link path moves files into the encrypted store. A database is
// built up to 20261006000001 (Fabric and IPFS columns still present), seeded with legacy
// rows, then taken through the documented procedure (docs/runbooks/fabric-retirement.md,
// docs/runbooks/legacy-documents.md): deploy → refused → export → resolve → deploy.
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { execFile, execFileSync, type ExecFileSyncOptions } from 'node:child_process';
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer as createHttp, type Server as HttpServer } from 'node:http';
import { createServer as createTcp, type Server as TcpServer } from 'node:net';
import { createHash, randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { PrismaClient } from '@prisma/client';

const backendDir = fileURLToPath(new URL('../../', import.meta.url));
const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const PDF = Buffer.concat([Buffer.from('%PDF-1.4\n'), randomBytes(2048), Buffer.from('\n%%EOF\n')]);
const PDF_SHA = createHash('sha256').update(PDF).digest('hex');
const GOOD_CID = 'Qm' + 'a'.repeat(44);
const MISSING_CID = 'Qm' + 'b'.repeat(44);
const LAB_CID = 'Qm' + 'c'.repeat(44);

let pg: StartedPostgreSqlContainer;
let su: PrismaClient;
let url: string;
let gateway: HttpServer;
let clamd: TcpServer;
let gatewayUrl: string;
let clamdPort: number;
const outDir = mkdtempSync(join(tmpdir(), 'mv-legacy-'));
let env: NodeJS.ProcessEnv;

const run = (args: string[], opts: ExecFileSyncOptions = {}) =>
  execFileSync(npx, args, {
    cwd: backendDir,
    env,
    encoding: 'utf8',
    stdio: 'pipe',
    shell: process.platform === 'win32',
    ...opts,
  });
const node = (script: string, extra: string[] = []) =>
  execFileSync(process.execPath, [script, '--out', outDir, ...extra], {
    cwd: backendDir,
    env,
    encoding: 'utf8',
    stdio: 'pipe',
  });

/** `prisma migrate deploy`; returns stdout+stderr and whether it succeeded. */
function deploy(schema?: string): { ok: boolean; out: string } {
  try {
    return { ok: true, out: run(['prisma', 'migrate', 'deploy', ...(schema ? ['--schema', schema] : [])]) as string };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string };
    return { ok: false, out: `${e.stdout ?? ''}${e.stderr ?? ''}` };
  }
}

beforeAll(async () => {
  gateway = createHttp((req, res) => {
    if (req.headers.authorization !== 'Bearer rotated-test-token') return res.writeHead(401).end();
    if (req.url === `/ipfs/${GOOD_CID}` || req.url === `/ipfs/${LAB_CID}`) return res.writeHead(200).end(PDF);
    return res.writeHead(404).end();
  });
  await new Promise<void>((r) => gateway.listen(0, '127.0.0.1', () => r()));
  gatewayUrl = `http://127.0.0.1:${(gateway.address() as { port: number }).port}`;
  clamd = createTcp((s) => {
    s.on('data', (d) => {
      if (d.subarray(-4).equals(Buffer.alloc(4))) s.end('stream: OK\0');
    });
  });
  await new Promise<void>((r) => clamd.listen(0, '127.0.0.1', () => r()));
  clamdPort = (clamd.address() as { port: number }).port;

  pg = await new PostgreSqlContainer('postgres:17-bookworm')
    .withDatabase('medivault')
    .withUsername('medivault')
    .withPassword('legacy-test-only-0123456789')
    .start();
  url = pg.getConnectionUri();
  env = {
    ...process.env,
    DATABASE_URL: url,
    MIGRATION_DATABASE_URL: url,
    MV_KEK: randomBytes(32).toString('base64'),
    CLAMAV_HOST: '127.0.0.1',
    CLAMAV_PORT: String(clamdPort),
    LEGACY_IPFS_GATEWAY: gatewayUrl,
    LEGACY_IPFS_TOKEN: 'rotated-test-token',
  };
  // Schema as it was before the retirement: every migration up to legacy_exports.
  const partial = mkdtempSync(join(tmpdir(), 'mv-mig-'));
  cpSync(join(backendDir, 'prisma', 'schema.prisma'), join(partial, 'schema.prisma'));
  const all = readdirSync(join(backendDir, 'prisma', 'migrations'));
  for (const m of all.filter((m) => m === 'migration_lock.toml' || m <= '20261006000001_legacy_exports')) {
    cpSync(join(backendDir, 'prisma', 'migrations', m), join(partial, 'migrations', m), { recursive: true });
  }
  const first = deploy(join(partial, 'schema.prisma'));
  rmSync(partial, { recursive: true, force: true });
  expect(first.ok, first.out).toBe(true);

  su = new PrismaClient({ datasourceUrl: url });
  await su.$executeRawUnsafe(`INSERT INTO hospitals (id, name, email, "registrationNumber", status, "updatedAt")
    VALUES ('H1', 'Legacy Hospital', 'legacy@test.invalid', 'LEG-1', 'approved', now())`);
  await su.$executeRawUnsafe(
    `INSERT INTO users ("userId", email, "pinHash", "updatedAt") VALUES ('U1', 'p@test.invalid', '${'x'.repeat(60)}', now())`,
  );
  await su.$executeRawUnsafe(
    `INSERT INTO patients (id, "userId", "fullName", "updatedAt") VALUES ('P1', 'U1', 'Legacy Patient', now())`,
  );
  await su.$executeRawUnsafe(`INSERT INTO fabric_pending_queue (id, channel, chaincode, "functionName", args, "updatedAt")
    VALUES ('Q1', 'audit', 'audit', 'logAccess', '["U1","P1"]', now())`);
  await su.$executeRawUnsafe(`INSERT INTO medical_records (id, "patientId", title, cid, url, sha256) VALUES
    ('MR-GOOD', 'P1', 'Old scan', '${GOOD_CID}', 'https://gateway.pinata.cloud/ipfs/${GOOD_CID}', '${PDF_SHA}'),
    ('MR-GONE', 'P1', 'Lost scan', '${MISSING_CID}', 'https://gateway.pinata.cloud/ipfs/${MISSING_CID}', '${'0'.repeat(64)}')`);
  await su.$executeRawUnsafe(`INSERT INTO lab_reports (id, "patientId", "hospitalId", "testName", "ipfsCid", "updatedAt")
    VALUES ('LR-1', 'P1', 'H1', 'Lipid profile', '${LAB_CID}', now())`);
}, 600_000);

afterAll(async () => {
  await su?.$disconnect();
  await pg?.stop();
  gateway?.close();
  clamd?.close();
  rmSync(outDir, { recursive: true, force: true });
});

describe('export before drop (Phase 6.1, 6.5)', () => {
  test('each drop migration refuses until its export is recorded; re-linked files land in the encrypted store', async () => {
    // Fabric first.
    let d = deploy();
    expect(d.ok).toBe(false);
    expect(d.out).toMatch(/Fabric data \(1 rows\) is not exported/);
    expect(await su.$queryRawUnsafe(`SELECT count(*)::int AS n FROM fabric_pending_queue`)).toEqual([{ n: 1 }]);
    expect(node('scripts/legacy-export-fabric.mts')).toMatch(/Exported 1 row/);
    expect(readFileSync(join(outDir, 'fabric_pending_queue.csv'), 'utf8')).toContain('Q1');
    run(['prisma', 'migrate', 'resolve', '--rolled-back', '20261006000002_retire_fabric']);

    // Then the gateway pointers: refused until exported.
    d = deploy();
    expect(d.ok).toBe(false);
    expect(d.out).toMatch(/Legacy document pointers \(3 rows\) are not exported/);
    expect(await su.$queryRawUnsafe(`SELECT count(*)::int AS n FROM fabric_pending_queue`).catch(() => 'gone')).toBe(
      'gone',
    );

    // Re-link with a (rotated) token: two objects exist on the gateway, one does not.
    // Asynchronous: the stub gateway and clamd are served by this process.
    const relinkOut = await new Promise<string>((resolve) =>
      execFile(
        process.execPath,
        ['scripts/legacy-export-ipfs.mts', '--out', outDir, '--relink'],
        { cwd: backendDir, env, encoding: 'utf8' },
        (_err, stdout) => resolve(stdout),
      ),
    );
    expect(relinkOut).toMatch(/re-linked 2, failed 1/);
    const outcomes = readFileSync(join(outDir, `ipfs-migration-${new Date().toISOString().slice(0, 10)}.csv`), 'utf8');
    expect(outcomes).toMatch(/medical_records,MR-GONE,.*,failed/);
    run(['prisma', 'migrate', 'resolve', '--rolled-back', '20261007000003_retire_ipfs']);

    d = deploy();
    expect(d.ok, d.out).toBe(true);
    const rows = await su.$queryRawUnsafe<
      Array<{ id: string; legacyDocumentUnavailable: boolean; migratedDocumentId: string | null }>
    >(`SELECT id, "legacyDocumentUnavailable", "migratedDocumentId"::text FROM medical_records ORDER BY id`);
    expect(rows).toEqual([
      { id: 'MR-GONE', legacyDocumentUnavailable: true, migratedDocumentId: null },
      { id: 'MR-GOOD', legacyDocumentUnavailable: false, migratedDocumentId: expect.any(String) },
    ]);
    const lab = await su.$queryRawUnsafe<Array<{ legacyDocumentUnavailable: boolean; docs: number }>>(
      `SELECT r."legacyDocumentUnavailable", (SELECT count(*)::int FROM clinical_documents d WHERE d."labReportId" = r.id) AS docs
       FROM lab_reports r WHERE r.id = 'LR-1'`,
    );
    expect(lab).toEqual([{ legacyDocumentUnavailable: false, docs: 1 }]);
    // The re-linked file is encrypted at rest: the stored chunk does not contain the plaintext.
    const chunk = await su.$queryRawUnsafe<Array<{ data: Uint8Array }>>(
      `SELECT c.data FROM file_chunks c JOIN medical_records m ON m."migratedDocumentId" IS NOT NULL
       JOIN clinical_documents d ON d.id = m."migratedDocumentId" WHERE c."fileId" = d."fileId"`,
    );
    expect(chunk).toHaveLength(1);
    expect(Buffer.from(chunk[0]?.data ?? new Uint8Array()).includes(PDF.subarray(9, 200))).toBe(false);
    const cols = await su.$queryRawUnsafe<Array<{ n: number }>>(
      `SELECT count(*)::int AS n FROM information_schema.columns
       WHERE table_schema = 'public' AND column_name IN ('cid', 'url', 'ipfsCid', 'pinataUrl', 'fabricTxId')`,
    );
    expect(cols).toEqual([{ n: 0 }]);
  }, 600_000);
});
