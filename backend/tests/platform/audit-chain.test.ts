// Phase 11.12: columns added to an audit table after sealing began are hashed only when set, so
// a row sealed before the column existed still verifies, and a later value is still covered.
import { describe, expect, it } from 'vitest';
import { rowHash } from '../../src/platform/audit/chain.ts';

const PREV = 'a'.repeat(64);
const sealedBefore = {
  id: '0190e2b0-0000-7000-8000-000000000001',
  seq: 41n,
  occurredAt: new Date('2026-10-10T08:00:00.000Z'),
  actorUserId: 'MV-P-1',
  actorRole: 'patient',
  portal: 'patient',
  decision: 'ANSWERED',
  costMicroInr: null,
  prevHash: PREV,
  rowHash: null,
  sealedAt: new Date('2026-10-10T08:01:00.000Z'),
};

describe('audit chain: later columns', () => {
  it('a row sealed before the token columns hashes the same once they exist (NULL)', () => {
    expect(rowHash(PREV, { ...sealedBefore, inputTokens: null, outputTokens: null })).toBe(rowHash(PREV, sealedBefore));
  });

  it('a value in a later column is part of the hash', () => {
    const base = rowHash(PREV, { ...sealedBefore, inputTokens: null, outputTokens: null });
    expect(rowHash(PREV, { ...sealedBefore, inputTokens: 1_200, outputTokens: null })).not.toBe(base);
    expect(rowHash(PREV, { ...sealedBefore, inputTokens: 1_200, outputTokens: 300 })).not.toBe(
      rowHash(PREV, { ...sealedBefore, inputTokens: 1_200, outputTokens: 301 }),
    );
  });

  it('other columns are still hashed when NULL (no change to the existing rule)', () => {
    expect(rowHash(PREV, { ...sealedBefore, costMicroInr: undefined })).not.toBe(rowHash(PREV, sealedBefore));
  });
});
