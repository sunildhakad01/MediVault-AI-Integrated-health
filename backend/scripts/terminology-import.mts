// npm run terminology:import -- --system icd10|snomed|loinc --version <release> [--path <dir>]
// Reads human-supplied release files (brief §4: never committed, default data/terminology/<system>/) and
// loads them with the owner connection (MIGRATION_DATABASE_URL). Fails clearly if the files are absent.
//   icd10   a WHO ClaML *.xml, or a two-column *.tsv (code <TAB> title)
//   loinc   Loinc.csv
//   snomed  sct2_Concept_Snapshot*.txt and sct2_Description_Snapshot-en*.txt (+ the optional
//           der2_iisssccRefset_ExtendedMapSnapshot*.txt, loaded as SNOMED → ICD-10 mappings)
// Exit code 0 = imported, 2 = could not run.
import 'dotenv/config';
import { createReadStream, existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { PrismaClient, type TerminologySystem } from '@prisma/client';
import {
  importConcepts,
  importMappings,
  parseIcd10Claml,
  parseIcd10Tsv,
  parseLoinc,
  parseSnomedDescriptions,
  parseSnomedIcd10Map,
  snomedConceptStatus,
} from '../src/modules/terminology/importer.ts';

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? undefined : process.argv[i + 1];
};
function fail(message: string): never {
  console.error(`terminology:import: ${message}`);
  process.exit(2);
}

const system = arg('system');
const version = arg('version');
if (system !== 'icd10' && system !== 'snomed' && system !== 'loinc') fail('--system must be icd10, snomed or loinc');
if (!version) fail('--version is required (the release, e.g. 2019 or 2.78); it is stored with every concept');
const cwd = process.env.INIT_CWD ?? process.cwd();
const given = arg('path') ?? join('data', 'terminology', system);
const dir = isAbsolute(given) ? given : resolve(cwd, given);
if (!existsSync(dir) || !statSync(dir).isDirectory())
  fail(`${dir} does not exist. The ${system} release files are human-supplied (brief §4): put them there, or pass --path.`);
const url = process.env.MIGRATION_DATABASE_URL;
if (!url) fail('MIGRATION_DATABASE_URL is required (owner connection)');

const files = readdirSync(dir);
const find = (re: RegExp) => {
  const hit = files.find((f) => re.test(f));
  return hit ? join(dir, hit) : null;
};
const need = (re: RegExp, what: string) => find(re) ?? fail(`no ${what} in ${dir} (looked for ${re})`);
const lines = (file: string) => createInterface({ input: createReadStream(file, 'utf8'), crlfDelay: Infinity });

const db = new PrismaClient({ datasourceUrl: url });
try {
  const upper: Record<string, TerminologySystem> = { icd10: 'ICD10', snomed: 'SNOMED', loinc: 'LOINC' };
  const target = upper[system] as TerminologySystem;
  let result: { concepts: number; retired: number };
  let mappings = 0;
  if (system === 'loinc') {
    result = await importConcepts(db, target, version, parseLoinc(lines(need(/^Loinc\.csv$/i, 'Loinc.csv'))));
  } else if (system === 'icd10') {
    const xml = find(/\.xml$/i);
    result = xml
      ? await importConcepts(db, target, version, parseIcd10Claml(readFileSync(xml, 'utf8')))
      : await importConcepts(db, target, version, parseIcd10Tsv(lines(need(/\.tsv$/i, 'a ClaML .xml or a .tsv'))));
  } else {
    const status = await snomedConceptStatus(lines(need(/^sct2_Concept_Snapshot.*\.txt$/i, 'sct2_Concept_Snapshot')));
    result = await importConcepts(db, target, version, parseSnomedDescriptions(lines(need(/^sct2_Description_Snapshot.*\.txt$/i, 'sct2_Description_Snapshot')), status));
    const map = find(/^der2_iisssccRefset_ExtendedMapSnapshot.*\.txt$/i);
    if (map) mappings = await importMappings(db, 'SNOMED', 'ICD10', version, parseSnomedIcd10Map(lines(map)));
  }
  console.log(`${target} ${version}: ${result.concepts} concepts read, ${result.retired} from earlier versions retired${mappings ? `, ${mappings} mappings` : ''}`);
} catch (err) {
  fail((err as Error).message);
} finally {
  await db.$disconnect();
}
