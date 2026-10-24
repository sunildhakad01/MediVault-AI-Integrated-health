// Phase 11.9 (D-5): re-embedding recomputes the vectors of the chunks `rag:clean` repaired,
// with the configured model only; it never mixes vector spaces or dimensions, changes nothing
// when any vector fails, and an interrupted write leaves the previous store intact.
import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { reembedDocs, writeAtomically } = require('../../rag/reembed.js');
const MODEL = 'st:bge-small-medivault';
const doc = (id: string, marked: boolean, model = MODEL) => ({
  content: `chunk ${id}`,
  embedding: [0, 0, 0],
  metadata: { id, embedding_model: model },
  ...(marked && { needs_reembed: true }),
});
const embed = async (t: string) => [t.length, 1, 2];

describe('re-embed', () => {
  it('only the marked chunks get new vectors; their flag is cleared and the model recorded', async () => {
    const docs = [doc('a', true), doc('b', false), doc('c', true)];
    expect(await reembedDocs(docs, embed, { model: MODEL })).toEqual({ reembedded: 2, dim: 3 });
    expect(docs.map((d) => d.embedding)).toEqual([
      [7, 1, 2],
      [0, 0, 0],
      [7, 1, 2],
    ]);
    expect(docs.some((d) => 'needs_reembed' in d)).toBe(false);
    expect(docs.every((d) => d.metadata.embedding_model === MODEL)).toBe(true);
  });

  it('refuses a partial run over vectors from another model (would mix vector spaces); --all replaces them all', async () => {
    const docs = [doc('a', true), doc('b', false, 'local:local-feature-hash-384')];
    await expect(reembedDocs(docs, embed, { model: MODEL })).rejects.toThrow(/--all/);
    expect(docs[0]?.needs_reembed).toBe(true);
    expect(await reembedDocs(docs, embed, { model: MODEL, all: true })).toMatchObject({ reembedded: 2 });
    expect(docs.every((d) => d.metadata.embedding_model === MODEL)).toBe(true);
  });

  it('a vector of another dimension, or a failed call, changes nothing', async () => {
    const docs = [doc('a', true), doc('b', false)];
    await expect(reembedDocs(docs, async () => [1, 2], { model: MODEL })).rejects.toThrow(/dimension/);
    await expect(
      reembedDocs(docs, async () => Promise.reject(new Error('embedder down')), { model: MODEL }),
    ).rejects.toThrow(/embedder down/);
    expect(docs[0]).toMatchObject({ embedding: [0, 0, 0], needs_reembed: true });
  });

  it('writes the store through a temporary file and a rename', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mv-reembed-'));
    const file = join(dir, 'store.json');
    writeFileSync(file, '[1]');
    writeAtomically(file, [2]);
    expect(readFileSync(file, 'utf8')).toBe('[2]');
    expect(readdirSync(dir)).toEqual(['store.json']);
  });
});
