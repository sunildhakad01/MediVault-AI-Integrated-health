// npm run legacy:export-ipfs [-- --relink] — Phase 6.1 (brief §3.2): documents that
// were stored on the public IPFS gateway (Pinata) before the encrypted file store.
//
// Always: exports every pointer to archive/legacy-data/ipfs-<date>/ (lab_reports with a
// CID/URL, every medical_records row) and records the export in legacy_exports, which
// migration 20261007000003_retire_ipfs requires before it drops the pointers.
//
// --relink (only with a ROTATED gateway token a human provides — the old keys are
// compromised): downloads each object, checks the stored SHA-256 where there is one,
// runs it through the normal upload pipeline (type sniff, ClamAV, image clean-up,
// encryption) and links it: medical_records.migratedDocumentId / a LAB_REPORT
// clinical_document. Every outcome is written to ipfs-migration-<date>.csv. Records
// that are not re-linked are flagged "being migrated" by the drop migration.
//   LEGACY_IPFS_GATEWAY  gateway base URL (default https://gateway.pinata.cloud)
//   LEGACY_IPFS_TOKEN    bearer token for the gateway (required with --relink)
// The CSVs are git-ignored (identifiers); only manifest.json is committed.
// Owner connection (MIGRATION_DATABASE_URL), system context. Exit 0 = done,
// 1 = some files could not be re-linked (they stay flagged), 2 = could not run.
import 'dotenv/config';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PrismaClient } from '@prisma/client';
import { withSystemContext } from '../src/platform/db/system.ts';
import { MAX_UPLOAD_BYTES, storeUpload } from '../src/platform/files/store.ts';

const url = process.env.MIGRATION_DATABASE_URL;
if (!url) {
  console.error('legacy:export-ipfs needs MIGRATION_DATABASE_URL (the owner connection).');
  process.exit(2);
}
const relink = process.argv.includes('--relink');
const gateway = (process.env.LEGACY_IPFS_GATEWAY || 'https://gateway.pinata.cloud').replace(/\/+$/, '');
const token = process.env.LEGACY_IPFS_TOKEN;
if (relink && !token) {
  console.error('--relink needs LEGACY_IPFS_TOKEN (a rotated gateway token; never reuse the leaked keys).');
  process.exit(2);
}
const outArg = process.argv.indexOf('--out');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const day = new Date().toISOString().slice(0, 10);
const outDir = outArg > 0 ? resolve(process.argv[outArg + 1] as string) : join(root, 'archive', 'legacy-data', `ipfs-${day}`);

type Row = Record<string, unknown>;
const cell = (v: unknown): string => {
  if (v === null || v === undefined) return '';
  const s = v instanceof Date ? v.toISOString() : String(v);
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

/** CID from a stored value: a bare CID, ipfs://CID or a gateway URL …/ipfs/CID. */
const cidOf = (v: unknown): string | null => {
  if (typeof v !== 'string' || !v || v === 'none') return null;
  const m = /(?:ipfs:\/\/|\/ipfs\/)([A-Za-z0-9]+)/.exec(v);
  if (m?.[1]) return m[1];
  return /^(Qm[1-9A-HJ-NP-Za-km-z]{44}|b[a-z2-7]{50,})$/.test(v) ? v : null;
};

async function download(cid: string): Promise<Buffer> {
  const res = await fetch(`${gateway}/ipfs/${encodeURIComponent(cid)}`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`gateway answered ${res.status}`);
  const len = Number(res.headers.get('content-length') ?? 0);
  if (len > MAX_UPLOAD_BYTES) throw new Error('larger than 25 MiB');
  const body = Buffer.from(await res.arrayBuffer());
  if (body.length > MAX_UPLOAD_BYTES) throw new Error('larger than 25 MiB');
  return body;
}

try {
  if (!(await columnExists('medical_records', 'cid'))) {
    console.log('Nothing to export: the legacy pointers are already gone.');
    process.exit(0);
  }
  mkdirSync(outDir, { recursive: true });
  const files: Array<{ name: string; rows: number; sha256: string }> = [];
  const write = (name: string, body: string, rows: number) => {
    writeFileSync(join(outDir, name), body, { mode: 0o600 });
    files.push({ name, rows, sha256: createHash('sha256').update(body).digest('hex') });
  };

  const labReports = await db.$queryRawUnsafe<Row[]>(
    `SELECT id, "patientId", "hospitalId", "labOrderId", "testName", "ipfsCid", "pinataUrl", "createdAt"
     FROM lab_reports WHERE "ipfsCid" IS NOT NULL OR "pinataUrl" IS NOT NULL ORDER BY id`,
  );
  const records = await db.$queryRawUnsafe<Row[]>(
    `SELECT id, "patientId", title, category::text AS category, cid, url, sha256, size, "mimeType", "uploadedBy",
            "migratedDocumentId", "createdAt"
     FROM medical_records ORDER BY id`,
  );
  write(
    'ipfs-lab-reports.csv',
    csv(['id', 'patientId', 'hospitalId', 'labOrderId', 'testName', 'ipfsCid', 'pinataUrl', 'createdAt'], labReports),
    labReports.length,
  );
  write(
    'ipfs-medical-records.csv',
    csv(['id', 'patientId', 'title', 'category', 'cid', 'url', 'sha256', 'size', 'mimeType', 'createdAt'], records),
    records.length,
  );

  const outcomes: Row[] = [];
  if (relink) {
    for (const r of records) {
      const cid = cidOf(r.cid) ?? cidOf(r.url);
      const base = { table: 'medical_records', id: r.id, cid };
      if (r.migratedDocumentId) {
        outcomes.push({ ...base, status: 'already-linked', documentId: r.migratedDocumentId });
        continue;
      }
      if (!cid) {
        outcomes.push({ ...base, status: 'no-cid' });
        continue;
      }
      try {
        const data = await download(cid);
        const expected = typeof r.sha256 === 'string' && /^[0-9a-f]{64}$/i.test(r.sha256) ? r.sha256.toLowerCase() : null;
        const actual = createHash('sha256').update(data).digest('hex');
        if (expected && expected !== actual) throw new Error('downloaded bytes do not match the stored SHA-256');
        const documentId = await withSystemContext(db, 'legacy.ipfs.relink', async (tx) => {
          const stored = await storeUpload(tx, {
            data,
            filename: String(r.title || 'document'),
            patientId: String(r.patientId),
            hospitalId: null,
            createdBy: String(r.uploadedBy || 'legacy-migration'),
            accept: 'document',
          });
          const doc = await tx.clinicalDocument.create({
            data: {
              patientId: String(r.patientId),
              fileId: stored.file.id,
              source: 'PATIENT_UPLOAD',
              category: r.category as 'report',
              title: String(r.title || 'Document').slice(0, 200),
              createdBy: String(r.uploadedBy || 'legacy-migration'),
            },
            select: { id: true },
          });
          await tx.$executeRaw`UPDATE medical_records SET "migratedDocumentId" = ${doc.id}::uuid WHERE id = ${String(r.id)}`;
          return doc.id;
        });
        outcomes.push({ ...base, status: 'relinked', documentId, sha256: actual });
      } catch (err) {
        outcomes.push({ ...base, status: 'failed', detail: (err as Error).message });
      }
    }
    for (const r of labReports) {
      const cid = cidOf(r.ipfsCid) ?? cidOf(r.pinataUrl);
      const base = { table: 'lab_reports', id: r.id, cid };
      if (!cid) {
        outcomes.push({ ...base, status: 'no-cid' });
        continue;
      }
      try {
        const data = await download(cid);
        const documentId = await withSystemContext(db, 'legacy.ipfs.relink', async (tx) => {
          if (await tx.clinicalDocument.findFirst({ where: { labReportId: String(r.id) }, select: { id: true } })) {
            throw new Error('already has a report file');
          }
          const stored = await storeUpload(tx, {
            data,
            filename: String(r.testName || 'lab-report'),
            patientId: String(r.patientId),
            hospitalId: String(r.hospitalId),
            createdBy: 'legacy-migration',
            accept: 'document',
          });
          const doc = await tx.clinicalDocument.create({
            data: {
              patientId: String(r.patientId),
              hospitalId: String(r.hospitalId),
              fileId: stored.file.id,
              source: 'LAB_REPORT',
              category: 'report',
              title: String(r.testName || 'Lab report').slice(0, 200),
              labReportId: String(r.id),
              createdBy: 'legacy-migration',
            },
            select: { id: true },
          });
          return doc.id;
        });
        outcomes.push({ ...base, status: 'relinked', documentId });
      } catch (err) {
        outcomes.push({ ...base, status: 'failed', detail: (err as Error).message });
      }
    }
    write(
      `ipfs-migration-${day}.csv`,
      csv(['table', 'id', 'cid', 'status', 'documentId', 'sha256', 'detail'], outcomes),
      outcomes.length,
    );
  }

  const total = labReports.length + records.length;
  const manifest = {
    export: 'ipfs',
    exportedAt: new Date().toISOString(),
    note: 'Pointers to documents on the retired public IPFS gateway (brief §3.2). CSVs are not committed; keep them with the database backups.',
    rowCount: total,
    relinked: outcomes.filter((o) => o.status === 'relinked').length,
    failed: outcomes.filter((o) => o.status === 'failed').length,
    files,
  };
  const manifestBody = JSON.stringify(manifest, null, 2) + '\n';
  writeFileSync(join(outDir, 'manifest.json'), manifestBody);
  const digest = createHash('sha256').update(manifestBody).digest('hex');
  await db.$executeRaw`
    INSERT INTO legacy_exports (name, "rowCount", sha256, location)
    VALUES ('ipfs', ${total}, ${digest}, ${outDir})
    ON CONFLICT (name) DO UPDATE SET "exportedAt" = now(), "rowCount" = EXCLUDED."rowCount",
      sha256 = EXCLUDED.sha256, location = EXCLUDED.location`;
  for (const f of files) console.log(`${f.name}: ${f.rows} row(s)`);
  if (relink) console.log(`re-linked ${manifest.relinked}, failed ${manifest.failed} (failed ones stay flagged)`);
  console.log(`Exported ${total} pointer row(s) to ${outDir}.`);
  if (manifest.failed) process.exitCode = 1;
} catch (err) {
  console.error(`legacy:export-ipfs failed: ${(err as Error).message}`);
  process.exitCode = 2;
} finally {
  await db.$disconnect();
}
