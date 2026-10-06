// Diagram engine data model (brief §7.0.7): one engine, many configurations. A configuration
// names its views and its regions; annotations are structured objects with coordinates
// (never images), validated here so the browser and the API agree. The artwork that draws a
// configuration lives with the web app; this module only knows region ids and their facts.

export type Side = 'LEFT' | 'RIGHT' | 'BILATERAL';
export const SIDES: readonly Side[] = ['LEFT', 'RIGHT', 'BILATERAL'];

export interface DiagramRegion {
  /** Stable id, e.g. 'knee'. */
  id: string;
  label: string;
  /** Views the region is drawn in. */
  views: readonly string[];
  /** Paired structures need a side on every finding (laterality invariant). */
  paired: boolean;
  /**
   * SNOMED CT body-structure binding. Kept as a table even without SNOMED files: null until
   * the terminology importer fills it — codes are never typed in by hand.
   */
  snomed: string | null;
}

export interface DiagramConfig {
  id: string;
  version: number;
  label: string;
  views: ReadonlyArray<{ id: string; label: string }>;
  regions: readonly DiagramRegion[];
  /** What a finding on this diagram is (e.g. pain, numbness). */
  findings: readonly string[];
  /** Annotation kinds this configuration accepts. */
  kinds: readonly AnnotationKind[];
  maxAnnotations: number;
}

export type AnnotationKind = 'pin' | 'area' | 'arrow';

/** One finding on a diagram. Coordinates are fractions (0–1) of the view's width and height. */
export interface Annotation {
  /** Client-generated id, stable while the finding is edited. */
  id: string;
  kind: AnnotationKind;
  view: string;
  region: string;
  side?: Side;
  finding: string;
  /** 0–10 (e.g. pain NRS at that site). */
  intensity?: number;
  x: number;
  y: number;
  /** Arrow end (radiating / referred symptoms). */
  x2?: number;
  y2?: number;
  note?: string;
}

const ID = /^[A-Za-z0-9_-]{1,40}$/;
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const unit = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;
const KNOWN = new Set(['id', 'kind', 'view', 'region', 'side', 'finding', 'intensity', 'x', 'y', 'x2', 'y2', 'note']);

/** Why an annotation list does not fit `config`, or null when it does. */
export function annotationsProblem(config: DiagramConfig, v: unknown): string | null {
  if (!Array.isArray(v)) return 'must be a list of findings';
  if (v.length > config.maxAnnotations) return `is limited to ${config.maxAnnotations} findings`;
  const ids = new Set<string>();
  for (const [i, a] of v.entries()) {
    const at = `finding ${i + 1}`;
    if (!isObject(a)) return `${at} is not a finding`;
    const extra = Object.keys(a).find((k) => !KNOWN.has(k));
    if (extra) return `${at}: unknown property ${extra}`;
    if (typeof a.id !== 'string' || !ID.test(a.id) || ids.has(a.id)) return `${at}: needs a unique id`;
    ids.add(a.id);
    if (!config.kinds.includes(a.kind as AnnotationKind)) return `${at}: not a kind this diagram accepts`;
    const region = config.regions.find((r) => r.id === a.region);
    if (!region) return `${at}: choose a body region`;
    if (typeof a.view !== 'string' || !region.views.includes(a.view))
      return `${at}: ${region.label} is not on that view`;
    // Laterality invariant: a paired structure refuses a finding without its side.
    if (region.paired) {
      if (!SIDES.includes(a.side as Side)) return `${at}: ${region.label} needs a side (left, right or both)`;
    } else if (a.side !== undefined) return `${at}: ${region.label} has no side`;
    if (!config.findings.includes(a.finding as string)) return `${at}: choose what the finding is`;
    if (
      a.intensity !== undefined &&
      !(typeof a.intensity === 'number' && Number.isInteger(a.intensity) && a.intensity >= 0 && a.intensity <= 10)
    )
      return `${at}: intensity must be a whole number from 0 to 10`;
    if (!unit(a.x) || !unit(a.y)) return `${at}: position must be on the diagram`;
    if (a.kind === 'arrow' ? !unit(a.x2) || !unit(a.y2) : a.x2 !== undefined || a.y2 !== undefined)
      return `${at}: ${a.kind === 'arrow' ? 'an arrow needs an end point' : 'only arrows have an end point'}`;
    if (a.note !== undefined && !(typeof a.note === 'string' && a.note.trim().length > 0 && a.note.length <= 200))
      return `${at}: a note is limited to 200 characters`;
  }
  return null;
}

/** Plain-language name of a finding's site, e.g. "Knee (left)". */
export function siteLabel(config: DiagramConfig, a: Pick<Annotation, 'region' | 'side'>): string {
  const r = config.regions.find((x) => x.id === a.region);
  const name = r?.label ?? a.region;
  return a.side ? `${name} (${a.side === 'BILATERAL' ? 'both sides' : a.side.toLowerCase()})` : name;
}

export interface SiteChange {
  region: string;
  side: Side | null;
  finding: string;
  site: string;
  kind: 'added' | 'removed' | 'changed' | 'unchanged';
  /** Highest intensity recorded at that site and finding (null when none was given). */
  before: number | null;
  after: number | null;
}

type SiteKey = string;
const keyOf = (a: Pick<Annotation, 'region' | 'side' | 'finding'>): SiteKey =>
  `${a.region}|${a.side ?? ''}|${a.finding}`;

function bySite(list: readonly Annotation[]) {
  const m = new Map<SiteKey, { a: Annotation; max: number | null }>();
  for (const a of list) {
    const k = keyOf(a);
    const cur = m.get(k);
    const i = a.intensity ?? null;
    if (!cur) m.set(k, { a, max: i });
    else if (i !== null && (cur.max === null || i > cur.max)) cur.max = i;
  }
  return m;
}

/**
 * Serial comparison of two dated charts (§7.0.7): by site and finding — annotation ids differ
 * between encounters, so findings are matched on where and what they are.
 */
export function compareCharts(
  config: DiagramConfig,
  before: readonly Annotation[],
  after: readonly Annotation[],
): SiteChange[] {
  const a = bySite(before);
  const b = bySite(after);
  const keys = [...new Set([...a.keys(), ...b.keys()])];
  const order = (k: SiteKey) => {
    const region = k.split('|')[0];
    return config.regions.findIndex((r) => r.id === region);
  };
  keys.sort((x, y) => order(x) - order(y) || x.localeCompare(y));
  return keys.map((k) => {
    const x = a.get(k);
    const y = b.get(k);
    const src = (y ?? x)?.a as Annotation;
    const kind = !x ? 'added' : !y ? 'removed' : x.max === y.max ? 'unchanged' : 'changed';
    return {
      region: src.region,
      side: src.side ?? null,
      finding: src.finding,
      site: siteLabel(config, src),
      kind,
      before: x ? x.max : null,
      after: y ? y.max : null,
    };
  });
}
