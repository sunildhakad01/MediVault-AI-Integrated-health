// AES-GCM tag length on stored files (Semgrep gcm-no-tag-length, V3). Node accepts a GCM tag of
// 4–16 bytes unless the decipher fixes the length, and a tag cut to its first bytes still
// verifies: a chunk row whose tag was shortened would open with 2^-32 forgery resistance.
// The store and secretbox fix it at 16 bytes. An in-memory stand-in for the two tables.
import { randomBytes } from 'node:crypto';
import { beforeAll, describe, expect, test } from 'vitest';

type Row = Record<string, unknown>;
const files: Row[] = [];
const chunks: Row[] = [];
const db = {
  fileObject: {
    create: async ({ data }: { data: Row }) => {
      const row = { ...data, id: `f${files.length}`, deletedAt: null };
      files.push(row);
      return { id: row.id };
    },
    findFirst: async ({ where }: { where: { id: string } }) => files.find((f) => f.id === where.id) ?? null,
  },
  fileChunk: {
    createMany: async ({ data }: { data: Row[] }) => {
      chunks.push(...data);
      return { count: data.length };
    },
    findUnique: async ({ where }: { where: { fileId_chunkNo: { fileId: string; chunkNo: number } } }) =>
      chunks.find((c) => c.fileId === where.fileId_chunkNo.fileId && c.chunkNo === where.fileId_chunkNo.chunkNo) ??
      null,
  },
};

let store: typeof import('../../src/platform/files/store.ts');
beforeAll(async () => {
  process.env.MV_KEK = randomBytes(32).toString('base64');
  store = await import('../../src/platform/files/store.ts');
});

const read = async (fileId: string) => {
  const parts: Buffer[] = [];
  for await (const p of store.decryptFile(db as never, fileId)) parts.push(p);
  return Buffer.concat(parts);
};

describe('stored file chunks', () => {
  test('a chunk whose authentication tag was cut to 4 bytes is refused', async () => {
    const pdf = Buffer.from('%PDF-1.4\n% tag length test\n%%EOF\n');
    const f = await store.storeGenerated(db as never, {
      data: pdf,
      filename: 'tag.pdf',
      patientId: 'p1',
      hospitalId: null,
      createdBy: 'test',
    });
    expect(await read(f.id)).toEqual(pdf);
    const chunk = chunks.find((c) => c.fileId === f.id) as Row;
    chunk.authTag = Buffer.from(chunk.authTag as Uint8Array).subarray(0, 4);
    await expect(read(f.id)).rejects.toThrow();
  });
});
