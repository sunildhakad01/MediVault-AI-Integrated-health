// Tamper-evident audit chain (brief §6 Phase 4.6):
//   rowHash = sha256(prevHash ‖ canonicalJSON(row))   in `seq` order, per table.
// Sealing runs as mv_audit_sealer (may only set prevHash/rowHash/sealedAt, once);
// verification recomputes the chain and reports the first broken link.
import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';

export const AUDIT_TABLES = ['access_audit', 'admin_audit', 'ai_audit'] as const;
export type AuditTable = (typeof AUDIT_TABLES)[number];

type Tx = Prisma.TransactionClient;
type Row = Record<string, unknown>;

const SEAL_COLUMNS = new Set(['prevHash', 'rowHash', 'sealedAt']);
/**
 * Columns added after rows were already being sealed. They are hashed only when set, so a row
 * sealed before the column existed (now NULL there) still verifies; a value written into one
 * later would change the hash (audit rows are append-only, so it cannot be).
 * ai_audit: tokens, Phase 11.12.
 */
const LATER_COLUMNS = new Set(['inputTokens', 'outputTokens']);
const GENESIS = '0'.repeat(64);

/** Stable JSON: sorted keys, bigint as decimal string, dates as ISO-8601 UTC. */
export function canonicalJSON(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'bigint') return JSON.stringify(value.toString());
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (Array.isArray(value)) return `[${value.map(canonicalJSON).join(',')}]`;
  if (typeof value === 'object') {
    const obj = value as Row;
    return `{${Object.keys(obj)
      .filter((k) => obj[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJSON(obj[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

export function rowHash(prevHash: string, row: Row): string {
  const content: Row = {};
  for (const [k, v] of Object.entries(row))
    if (!SEAL_COLUMNS.has(k) && !(LATER_COLUMNS.has(k) && v === null)) content[k] = v;
  return createHash('sha256').update(prevHash).update(canonicalJSON(content)).digest('hex');
}

const ident = (t: AuditTable) => `"${t}"`;

/**
 * Seals the oldest unsealed rows of one table. Only rows whose transaction has
 * certainly finished are eligible (occurredAt — the transaction start — older
 * than `settleMs`, longer than any request transaction may live), and never past
 * an unsealed lower `seq` that is not yet eligible, so the chain order is final.
 */
export async function sealBatch(tx: Tx, table: AuditTable, limit = 500, settleMs = 30_000): Promise<number> {
  const t = ident(table);
  // One sealer per table at a time: two workers chaining from the same last hash would
  // fork the chain. Held until the caller's transaction ends.
  await tx.$executeRawUnsafe(`SELECT pg_advisory_xact_lock(hashtext($1))`, `audit.seal:${table}`);
  // The cut-off comes from the database clock, the clock occurredAt was taken from: an API or
  // worker host whose clock differs from the database's must not shift what counts as settled.
  const clock = await tx.$queryRawUnsafe<Array<{ cutoff: Date }>>(
    `SELECT clock_timestamp() - make_interval(secs => $1::float8) AS cutoff`,
    settleMs / 1000,
  );
  const cutoff = clock[0]?.cutoff;
  if (!cutoff) throw new Error('audit seal: the database returned no time');
  const blocker = await tx.$queryRawUnsafe<Array<{ seq: bigint | null }>>(
    `SELECT min("seq") AS seq FROM ${t} WHERE "sealedAt" IS NULL AND "occurredAt" >= $1`,
    cutoff,
  );
  const ceiling = blocker[0]?.seq ?? null;
  const rows = await tx.$queryRawUnsafe<Row[]>(
    `SELECT * FROM ${t} WHERE "sealedAt" IS NULL AND "occurredAt" < $1 ${ceiling === null ? '' : 'AND "seq" < $3'}
     ORDER BY "seq" LIMIT $2`,
    ...(ceiling === null ? [cutoff, limit] : [cutoff, limit, ceiling]),
  );
  if (!rows.length) return 0;
  const last = await tx.$queryRawUnsafe<Array<{ rowHash: string }>>(
    `SELECT "rowHash" FROM ${t} WHERE "sealedAt" IS NOT NULL ORDER BY "seq" DESC LIMIT 1`,
  );
  let prev = last[0]?.rowHash ?? GENESIS;
  const sealedAt = new Date();
  for (const row of rows) {
    const hash = rowHash(prev, row);
    await tx.$executeRawUnsafe(
      `UPDATE ${t} SET "prevHash" = $1, "rowHash" = $2, "sealedAt" = $3 WHERE "id" = $4::uuid`,
      prev,
      hash,
      sealedAt,
      row.id,
    );
    prev = hash;
  }
  return rows.length;
}

export interface VerifyResult {
  table: AuditTable;
  checked: number;
  ok: boolean;
  brokenAtSeq?: string;
  reason?: string;
}

/** Recomputes the whole sealed chain of one table in `seq` order. */
export async function verifyChain(tx: Tx, table: AuditTable, pageSize = 2000): Promise<VerifyResult> {
  const t = ident(table);
  let prev = GENESIS;
  let afterSeq = -1n;
  let checked = 0;
  for (;;) {
    const rows = await tx.$queryRawUnsafe<Row[]>(
      `SELECT * FROM ${t} WHERE "sealedAt" IS NOT NULL AND "seq" > $1 ORDER BY "seq" LIMIT $2`,
      afterSeq,
      pageSize,
    );
    if (!rows.length) break;
    for (const row of rows) {
      const seq = String(row.seq);
      if (row.prevHash !== prev)
        return { table, checked, ok: false, brokenAtSeq: seq, reason: 'prevHash does not match the previous row' };
      if (row.rowHash !== rowHash(prev, row))
        return { table, checked, ok: false, brokenAtSeq: seq, reason: 'row content does not match its hash' };
      prev = row.rowHash as string;
      afterSeq = row.seq as bigint;
      checked++;
    }
  }
  return { table, checked, ok: true };
}
