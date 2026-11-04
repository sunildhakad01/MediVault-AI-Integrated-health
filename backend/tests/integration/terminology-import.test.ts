// Terminology import against PostgreSQL (brief §7.0.12): a new version retires the earlier one without
// deleting it, so records keep the concept they were coded with. Made-up codes only; the release files are
// human-supplied. The command refuses clearly when they are absent.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { startTestDb, type TestDb } from './helpers/db.ts';
import { importConcepts, importMappings } from '../../src/modules/terminology/importer.ts';

let db: TestDb;
beforeAll(async () => {
  db = await startTestDb();
}, 180_000);
afterAll(async () => {
  await db.stop();
});

describe('terminology import', () => {
  test('a new version retires the earlier one; nothing is deleted', async () => {
    const su = db.su as never;
    const v1 = await importConcepts(su, 'ICD10', 'zz-1', [
      { code: 'ZZ0', display: 'Made-up one', active: true },
      { code: 'ZZ1', display: 'Made-up two', active: true },
    ]);
    expect(v1).toEqual({ concepts: 2, retired: 0 });
    const v2 = await importConcepts(su, 'ICD10', 'zz-2', [
      { code: 'ZZ0', display: 'Made-up one, revised', active: true },
    ]);
    expect(v2).toEqual({ concepts: 1, retired: 2 });
    const rows = await db.su.terminologyConcept.findMany({
      where: { system: 'ICD10', code: { startsWith: 'ZZ' } },
      orderBy: [{ version: 'asc' }, { code: 'asc' }],
    });
    expect(rows.map((r) => [r.version, r.code, r.active])).toEqual([
      ['zz-1', 'ZZ0', false],
      ['zz-1', 'ZZ1', false],
      ['zz-2', 'ZZ0', true],
    ]);
  });

  test('importing the same version twice adds nothing and keeps it active', async () => {
    const su = db.su as never;
    await importConcepts(su, 'LOINC', 'zz-1', [{ code: 'ZZ1-1', display: 'Made-up', active: true }]);
    const again = await importConcepts(su, 'LOINC', 'zz-1', [{ code: 'ZZ1-1', display: 'Made-up', active: true }]);
    expect(again.retired).toBe(0);
    expect(await db.su.terminologyConcept.count({ where: { system: 'LOINC', code: 'ZZ1-1', active: true } })).toBe(1);
  });

  test('an empty file imports nothing and retires nothing', async () => {
    await expect(importConcepts(db.su as never, 'ICD10', 'zz-3', [])).rejects.toThrow(/nothing imported/);
    expect(await db.su.terminologyConcept.count({ where: { system: 'ICD10', version: 'zz-2', active: true } })).toBe(1);
  });

  test('mappings load once per version', async () => {
    const su = db.su as never;
    const map = [{ fromCode: '9001', toCode: 'ZZ0', mapType: 'SNOMED_ICD10_MAP' }];
    await importMappings(su, 'SNOMED', 'ICD10', 'zz-1', map);
    await importMappings(su, 'SNOMED', 'ICD10', 'zz-1', map);
    expect(await db.su.terminologyMapping.count({ where: { fromCode: '9001', version: 'zz-1' } })).toBe(1);
  });

  test('the command refuses clearly when the release files are absent', () => {
    const backend = fileURLToPath(new URL('../../', import.meta.url));
    const r = spawnSync(
      process.execPath,
      ['scripts/terminology-import.mts', '--system', 'snomed', '--version', 'zz', '--path', 'does-not-exist-here'],
      {
        cwd: backend,
        encoding: 'utf8',
        env: { ...process.env, INIT_CWD: backend, MIGRATION_DATABASE_URL: db.superUrl },
      },
    );
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/human-supplied/);
  });
});
