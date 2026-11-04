// Terminology importers (brief §4, §7.0.12): read human-supplied release files, nothing is bundled or
// invented. Formats: ICD-10 WHO ClaML (or a two-column TSV), LOINC `Loinc.csv`, SNOMED CT RF2 snapshot.
// A new version is added and earlier versions of the system become inactive; rows are never deleted,
// so a signed record keeps the concept it was coded with.
import type { PrismaClient, TerminologySystem } from '@prisma/client';

export interface Concept {
  code: string;
  display: string;
  active: boolean;
}
export interface Mapping {
  fromCode: string;
  toCode: string;
  mapType: string;
}

/** One CSV line into fields ("" escapes a quote). */
export function csvFields(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cur += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      out.push(cur);
      cur = '';
    } else cur += c;
  }
  out.push(cur);
  return out;
}

/** LOINC `Loinc.csv`: LOINC_NUM, LONG_COMMON_NAME, STATUS (ACTIVE and TRIAL are usable). */
export async function* parseLoinc(lines: AsyncIterable<string> | Iterable<string>): AsyncGenerator<Concept> {
  let cols: Record<string, number> | null = null;
  for await (const line of lines) {
    if (!line.trim()) continue;
    const f = csvFields(line);
    if (!cols) {
      cols = Object.fromEntries(f.map((name, i) => [name.trim(), i]));
      for (const need of ['LOINC_NUM', 'LONG_COMMON_NAME', 'STATUS'])
        if (cols[need] === undefined) throw new Error(`Loinc.csv has no ${need} column: is this the LOINC table file?`);
      continue;
    }
    const code = f[cols.LOINC_NUM as number];
    const display = f[cols.LONG_COMMON_NAME as number];
    if (!code || !display) continue;
    const status = f[cols.STATUS as number];
    yield { code, display, active: status === 'ACTIVE' || status === 'TRIAL' };
  }
}

/** Two-column ICD-10 file: code <TAB> title. */
export async function* parseIcd10Tsv(lines: AsyncIterable<string> | Iterable<string>): AsyncGenerator<Concept> {
  for await (const line of lines) {
    if (!line.trim()) continue;
    const [code, ...rest] = line.split('\t');
    const display = rest.join(' ').trim();
    if (!code?.trim() || !display) throw new Error(`ICD-10 TSV line is not "code<TAB>title": ${line.slice(0, 60)}`);
    yield { code: code.trim(), display, active: true };
  }
}

const XML_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unescapeXml = (s: string) => s.replace(/&(amp|lt|gt|quot|apos);/g, (_, e: string) => XML_ENTITIES[e] as string);

/** WHO ClaML: each `<Class code="…" kind="category">` with its preferred rubric's label. */
export function parseIcd10Claml(xml: string): Concept[] {
  const out: Concept[] = [];
  for (const m of xml.matchAll(/<Class\s+([^>]*)>([\s\S]*?)<\/Class>/g)) {
    const attrs = m[1] as string;
    if (!/kind="category"/.test(attrs)) continue;
    const code = attrs.match(/code="([^"]+)"/)?.[1];
    const rubric = (m[2] as string).match(/<Rubric[^>]*kind="preferred"[^>]*>\s*<Label[^>]*>([\s\S]*?)<\/Label>/)?.[1];
    if (!code || !rubric) continue;
    const display = unescapeXml(
      rubric
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim(),
    );
    if (display) out.push({ code, display, active: true });
  }
  return out;
}

const SNOMED_FSN = '900000000000003001';
const SNOMED_ICD10_MAP_REFSET = '447562003';

/** RF2 `sct2_Concept_Snapshot`: id → active. */
export async function snomedConceptStatus(
  lines: AsyncIterable<string> | Iterable<string>,
): Promise<Map<string, boolean>> {
  const out = new Map<string, boolean>();
  let header = true;
  for await (const line of lines) {
    if (header) {
      header = false;
      continue;
    }
    const f = line.split('\t');
    if (f[0]) out.set(f[0], f[2] === '1');
  }
  return out;
}

/** RF2 `sct2_Description_Snapshot`: the active fully specified name of each concept. */
export async function* parseSnomedDescriptions(
  lines: AsyncIterable<string> | Iterable<string>,
  status: Map<string, boolean>,
): AsyncGenerator<Concept> {
  let header = true;
  for await (const line of lines) {
    if (header) {
      header = false;
      continue;
    }
    const f = line.split('\t');
    if (f[2] !== '1' || f[6] !== SNOMED_FSN) continue;
    const code = f[4] as string;
    const display = f[7] as string;
    if (code && display) yield { code, display, active: status.get(code) ?? false };
  }
}

/** RF2 extended map refset: active SNOMED → ICD-10 targets, in priority order within the file. */
export async function* parseSnomedIcd10Map(lines: AsyncIterable<string> | Iterable<string>): AsyncGenerator<Mapping> {
  let header = true;
  for await (const line of lines) {
    if (header) {
      header = false;
      continue;
    }
    const f = line.split('\t');
    if (f[2] !== '1' || f[4] !== SNOMED_ICD10_MAP_REFSET) continue;
    const target = (f[10] ?? '').trim();
    if (f[5] && target) yield { fromCode: f[5], toCode: target, mapType: 'SNOMED_ICD10_MAP' };
  }
}

const BATCH = 1000;

/** Loads one version of a system; earlier versions become inactive. Returns how many rows were read. */
export async function importConcepts(
  db: PrismaClient,
  system: TerminologySystem,
  version: string,
  concepts: AsyncIterable<Concept> | Iterable<Concept>,
): Promise<{ concepts: number; retired: number }> {
  let n = 0;
  let batch: Concept[] = [];
  const flush = async () => {
    if (!batch.length) return;
    await db.terminologyConcept.createMany({
      data: batch.map((c) => ({
        system,
        code: c.code.slice(0, 64),
        version,
        display: c.display.slice(0, 500),
        active: c.active,
      })),
      skipDuplicates: true,
    });
    batch = [];
  };
  for await (const c of concepts) {
    batch.push(c);
    n++;
    if (batch.length >= BATCH) await flush();
  }
  await flush();
  if (n === 0) throw new Error(`no ${system} concepts found in the file: nothing imported`);
  const { count: retired } = await db.terminologyConcept.updateMany({
    where: { system, active: true, NOT: { version } },
    data: { active: false },
  });
  return { concepts: n, retired };
}

export async function importMappings(
  db: PrismaClient,
  fromSystem: TerminologySystem,
  toSystem: TerminologySystem,
  version: string,
  mappings: AsyncIterable<Mapping> | Iterable<Mapping>,
): Promise<number> {
  let n = 0;
  let batch: Mapping[] = [];
  const flush = async () => {
    if (!batch.length) return;
    await db.terminologyMapping.createMany({
      data: batch.map((m) => ({
        fromSystem,
        fromCode: m.fromCode,
        toSystem,
        toCode: m.toCode,
        mapType: m.mapType,
        version,
      })),
      skipDuplicates: true,
    });
    batch = [];
  };
  for await (const m of mappings) {
    batch.push(m);
    n++;
    if (batch.length >= BATCH) await flush();
  }
  await flush();
  return n;
}
