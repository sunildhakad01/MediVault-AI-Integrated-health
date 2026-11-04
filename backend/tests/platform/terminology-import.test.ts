// Terminology importers (brief §7.0.12). The fixtures are made-up codes ("ZZ…") in each release format:
// these tests prove the parsing, not any clinical content. The database half is in
// tests/integration/terminology-import.test.ts.
import { describe, expect, test } from 'vitest';
import {
  csvFields,
  parseIcd10Claml,
  parseIcd10Tsv,
  parseLoinc,
  parseSnomedDescriptions,
  parseSnomedIcd10Map,
  snomedConceptStatus,
} from '../../src/modules/terminology/importer.ts';

const collect = async <T>(g: AsyncIterable<T>) => {
  const out: T[] = [];
  for await (const x of g) out.push(x);
  return out;
};

describe('LOINC', () => {
  test('reads code, name and status; quoted commas survive; deprecated is inactive', async () => {
    const rows = await collect(
      parseLoinc([
        '"LOINC_NUM","COMPONENT","LONG_COMMON_NAME","STATUS"',
        '"ZZ001-1","x","Made-up, with a comma","ACTIVE"',
        '"ZZ002-2","x","Made-up ""quoted""","TRIAL"',
        '"ZZ003-3","x","Made-up old","DEPRECATED"',
      ]),
    );
    expect(rows).toEqual([
      { code: 'ZZ001-1', display: 'Made-up, with a comma', active: true },
      { code: 'ZZ002-2', display: 'Made-up "quoted"', active: true },
      { code: 'ZZ003-3', display: 'Made-up old', active: false },
    ]);
  });

  test('a file without the LOINC columns is refused', async () => {
    await expect(collect(parseLoinc(['a,b,c', '1,2,3']))).rejects.toThrow(/LOINC_NUM/);
  });

  test('csvFields keeps empty fields', () => {
    expect(csvFields('a,,"b,c",')).toEqual(['a', '', 'b,c', '']);
  });
});

describe('ICD-10', () => {
  test('ClaML: categories with their preferred rubric; chapters and blocks are skipped; entities decoded', () => {
    const xml = `<ClaML>
      <Class code="ZZ" kind="chapter"><Rubric kind="preferred"><Label>Chapter</Label></Rubric></Class>
      <Class code="ZZ0" kind="category"><Rubric id="1" kind="preferred"><Label xml:lang="en">Made-up &amp; more</Label></Rubric><Rubric kind="inclusion"><Label>Other</Label></Rubric></Class>
      <Class code="ZZ0.1" kind="category"><Rubric kind="preferred"><Label>Made-up <Reference>x</Reference> ref</Label></Rubric></Class>
    </ClaML>`;
    expect(parseIcd10Claml(xml)).toEqual([
      { code: 'ZZ0', display: 'Made-up & more', active: true },
      { code: 'ZZ0.1', display: 'Made-up x ref', active: true },
    ]);
  });

  test('TSV: code and title; a malformed line is refused rather than skipped', async () => {
    expect(await collect(parseIcd10Tsv(['ZZ0\tMade-up one', '', 'ZZ1\tMade-up two']))).toEqual([
      { code: 'ZZ0', display: 'Made-up one', active: true },
      { code: 'ZZ1', display: 'Made-up two', active: true },
    ]);
    await expect(collect(parseIcd10Tsv(['no tab here']))).rejects.toThrow(/code<TAB>title/);
  });
});

describe('SNOMED CT RF2', () => {
  const concepts = [
    'id\teffectiveTime\tactive\tmoduleId\tdefinitionStatusId',
    '9001\t2026\t1\tm\td',
    '9002\t2026\t0\tm\td',
  ];
  const descriptions = [
    'id\teffectiveTime\tactive\tmoduleId\tconceptId\tlanguageCode\ttypeId\tterm\tcaseSignificanceId',
    '1\t2026\t1\tm\t9001\ten\t900000000000003001\tMade-up (disorder)\tc',
    '2\t2026\t1\tm\t9001\ten\t900000000000013009\tSynonym\tc',
    '3\t2026\t0\tm\t9001\ten\t900000000000003001\tRetired name\tc',
    '4\t2026\t1\tm\t9002\ten\t900000000000003001\tInactive concept (disorder)\tc',
  ];

  test('the active fully specified name of each concept, with the concept’s own status', async () => {
    const status = await snomedConceptStatus(concepts);
    expect(await collect(parseSnomedDescriptions(descriptions, status))).toEqual([
      { code: '9001', display: 'Made-up (disorder)', active: true },
      { code: '9002', display: 'Inactive concept (disorder)', active: false },
    ]);
  });

  test('the ICD-10 map: active rows of that refset with a target', async () => {
    const head =
      'id\teffectiveTime\tactive\tmoduleId\trefsetId\treferencedComponentId\tmapGroup\tmapPriority\tmapRule\tmapAdvice\tmapTarget\tcorrelationId\tmapCategoryId';
    const rows = await collect(
      parseSnomedIcd10Map([
        head,
        'a\t2026\t1\tm\t447562003\t9001\t1\t1\tTRUE\tadvice\tZZ0.1\tc\td',
        'b\t2026\t0\tm\t447562003\t9001\t1\t2\tTRUE\tadvice\tZZ0.2\tc\td',
        'c\t2026\t1\tm\t447562003\t9002\t1\t1\tTRUE\tadvice\t\tc\td',
        'd\t2026\t1\tm\t111111111\t9001\t1\t1\tTRUE\tadvice\tZZ0.3\tc\td',
      ]),
    );
    expect(rows).toEqual([{ fromCode: '9001', toCode: 'ZZ0.1', mapType: 'SNOMED_ICD10_MAP' }]);
  });
});
