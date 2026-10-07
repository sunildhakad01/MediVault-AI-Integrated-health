import { describe, isFdi } from './notation.ts';

// The odontogram is the dental record (brief §7.3): per tooth, items on the whole tooth or on
// one surface, each EXISTING (found), PLANNED (treatment plan) or COMPLETED (done in this visit).
// A version is a whole chart; the next visit's version is a new document, never an edit of the
// signed one. The diff compares two versions tooth by tooth.

export const SURFACES = ['M', 'D', 'O_I', 'B_L', 'L_P', 'CERVICAL', 'ROOT'] as const;
export type Surface = (typeof SURFACES)[number];
export const SURFACE_LABELS: Record<Surface, string> = {
  M: 'mesial',
  D: 'distal',
  O_I: 'occlusal / incisal',
  B_L: 'buccal / labial',
  L_P: 'lingual / palatal',
  CERVICAL: 'cervical',
  ROOT: 'root',
};

export const ITEM_STATES = ['EXISTING', 'PLANNED', 'COMPLETED'] as const;
export type ItemState = (typeof ITEM_STATES)[number];

export const DENTITIONS = ['PERMANENT', 'PRIMARY', 'MIXED'] as const;
export type DentitionKind = (typeof DENTITIONS)[number];

/** Findings that describe what is there; never planned. */
const FINDINGS_ONLY = [
  'CARIES',
  'WEAR',
  'HYPOPLASIA',
  'FLUOROSIS',
  'FRACTURE',
  'MISSING',
  'UNERUPTED',
  'IMPACTED',
  'RETAINED_ROOT',
] as const;
/** Treatments: found (EXISTING), planned or done. */
const TREATMENTS = [
  'RESTORATION',
  'SEALANT',
  'VENEER',
  'CROWN',
  'BRIDGE_ABUTMENT',
  'BRIDGE_PONTIC',
  'IMPLANT',
  'RCT',
  'PULPOTOMY',
] as const;
/** Procedures that only exist as plan items. */
const PLAN_ONLY = ['EXTRACTION'] as const;
export const ITEM_CODES = [...FINDINGS_ONLY, ...TREATMENTS, ...PLAN_ONLY] as const;
export type ItemCode = (typeof ITEM_CODES)[number];

/** Codes recorded on one surface; the rest are whole-tooth. Fracture and wear may be either. */
export const SURFACE_CODES: readonly ItemCode[] = [
  'CARIES',
  'RESTORATION',
  'SEALANT',
  'VENEER',
  'WEAR',
  'HYPOPLASIA',
  'FLUOROSIS',
  'FRACTURE',
];
export const TOOTH_CODES: readonly ItemCode[] = [
  'MISSING',
  'UNERUPTED',
  'IMPACTED',
  'RETAINED_ROOT',
  'CROWN',
  'BRIDGE_ABUTMENT',
  'BRIDGE_PONTIC',
  'IMPLANT',
  'RCT',
  'PULPOTOMY',
  'EXTRACTION',
  'FRACTURE',
  'WEAR',
];

export const CODE_LABELS: Record<ItemCode, string> = {
  CARIES: 'Caries',
  WEAR: 'Wear',
  HYPOPLASIA: 'Hypoplasia',
  FLUOROSIS: 'Fluorosis',
  FRACTURE: 'Fracture',
  MISSING: 'Missing',
  UNERUPTED: 'Unerupted',
  IMPACTED: 'Impacted',
  RETAINED_ROOT: 'Retained root',
  RESTORATION: 'Restoration',
  SEALANT: 'Sealant',
  VENEER: 'Veneer',
  CROWN: 'Crown',
  BRIDGE_ABUTMENT: 'Bridge abutment',
  BRIDGE_PONTIC: 'Bridge pontic',
  IMPLANT: 'Implant',
  RCT: 'Root canal treatment',
  PULPOTOMY: 'Pulpotomy',
  EXTRACTION: 'Extraction',
};

export const ICDAS = [1, 2, 3, 4, 5, 6] as const;
export const CARIES_DEPTH = ['ENAMEL', 'OUTER_DENTINE', 'INNER_DENTINE', 'PULP'] as const;
export const MATERIALS = [
  'AMALGAM',
  'COMPOSITE',
  'GIC',
  'CERAMIC',
  'METAL_CERAMIC',
  'ZIRCONIA',
  'GOLD',
  'METAL',
  'TEMPORARY',
  'OTHER',
] as const;
export const RESTORATION_CONDITION = [
  'SATISFACTORY',
  'DEFECTIVE_MARGIN',
  'FRACTURED',
  'SECONDARY_CARIES',
  'OVERHANG',
] as const;
export const MISSING_REASONS = ['CARIES', 'PERIODONTAL', 'ORTHODONTIC', 'TRAUMA', 'CONGENITAL', 'UNKNOWN'] as const;
export const OBTURATION_QUALITY = ['ADEQUATE', 'SHORT', 'OVEREXTENDED', 'VOIDS', 'UNKNOWN'] as const;
export const WEAR_TYPES = ['ATTRITION', 'ABRASION', 'EROSION', 'ABFRACTION'] as const;
/** Miller tooth mobility 0–III. */
export const MOBILITY = [0, 1, 2, 3] as const;

export interface ChartItem {
  surface?: Surface;
  code: ItemCode;
  state: ItemState;
  icdas?: (typeof ICDAS)[number];
  depth?: (typeof CARIES_DEPTH)[number];
  material?: (typeof MATERIALS)[number];
  condition?: (typeof RESTORATION_CONDITION)[number];
  reason?: (typeof MISSING_REASONS)[number];
  quality?: (typeof OBTURATION_QUALITY)[number];
  wear?: (typeof WEAR_TYPES)[number];
  note?: string;
}
export interface ChartTooth {
  tooth: number;
  mobility?: (typeof MOBILITY)[number];
  notes?: string;
  items: ChartItem[];
}
export interface OdontogramContent {
  dentition: DentitionKind;
  teeth: ChartTooth[];
}

const inList = <T extends readonly unknown[]>(list: T, v: unknown): v is T[number] => list.includes(v as T[number]);
const PRIMARY_OK: Record<DentitionKind, (primary: boolean) => boolean> = {
  PERMANENT: (p) => !p,
  PRIMARY: (p) => p,
  MIXED: () => true,
};

/** Words for one item, e.g. "Caries ICDAS 5, inner dentine — occlusal / incisal (planned)". */
export function itemText(i: ChartItem): string {
  const d: string[] = [];
  if (i.icdas) d.push(`ICDAS ${i.icdas}`);
  if (i.depth) d.push(i.depth.replace(/_/g, ' ').toLowerCase());
  if (i.material) d.push(i.material.replace(/_/g, ' ').toLowerCase());
  if (i.condition) d.push(i.condition.replace(/_/g, ' ').toLowerCase());
  if (i.reason) d.push(`reason: ${i.reason.replace(/_/g, ' ').toLowerCase()}`);
  if (i.quality) d.push(`obturation ${i.quality.toLowerCase()}`);
  if (i.wear) d.push(i.wear.toLowerCase());
  const where = i.surface ? ` — ${SURFACE_LABELS[i.surface]}` : '';
  const state = i.state === 'EXISTING' ? '' : ` (${i.state.toLowerCase()})`;
  return `${CODE_LABELS[i.code]}${d.length ? ` ${d.join(', ')}` : ''}${where}${state}`;
}

/** Problems with one item (details each code needs; which states it may take). */
export function itemProblem(i: ChartItem): string | null {
  if (!inList(ITEM_CODES, i.code)) return 'Choose what was found or planned';
  if (!inList(ITEM_STATES, i.state)) return 'Choose existing, planned or completed';
  const label = CODE_LABELS[i.code];
  if (i.surface !== undefined && (!inList(SURFACES, i.surface) || !SURFACE_CODES.includes(i.code)))
    return `${label} is recorded on the whole tooth`;
  if (i.surface === undefined && !TOOTH_CODES.includes(i.code)) return `${label} needs a surface`;
  if ((FINDINGS_ONLY as readonly string[]).includes(i.code) && i.state !== 'EXISTING')
    return `${label} is a finding — plan its treatment instead`;
  if ((PLAN_ONLY as readonly string[]).includes(i.code) && i.state === 'EXISTING')
    return `${label} is planned or completed`;
  if (i.code === 'CARIES' && !inList(ICDAS, i.icdas)) return 'Caries needs its ICDAS code (1–6)';
  if (i.depth !== undefined && (i.code !== 'CARIES' || !inList(CARIES_DEPTH, i.depth)))
    return 'Depth applies to caries only';
  if (['RESTORATION', 'CROWN', 'BRIDGE_ABUTMENT', 'BRIDGE_PONTIC', 'VENEER'].includes(i.code)) {
    if (!inList(MATERIALS, i.material)) return `${label} needs its material`;
    if (i.code === 'RESTORATION' && i.state === 'EXISTING' && !inList(RESTORATION_CONDITION, i.condition))
      return 'An existing restoration needs its condition';
  } else if (i.material !== undefined) return `Material does not apply to ${label.toLowerCase()}`;
  if (i.condition !== undefined && i.code !== 'RESTORATION') return 'Condition applies to restorations only';
  if (i.code === 'MISSING' && !inList(MISSING_REASONS, i.reason)) return 'A missing tooth needs the reason';
  if (i.reason !== undefined && i.code !== 'MISSING') return 'A reason applies to missing teeth only';
  if (i.code === 'RCT' && i.state !== 'PLANNED' && !inList(OBTURATION_QUALITY, i.quality))
    return 'Root canal treatment needs the obturation quality';
  if (i.quality !== undefined && i.code !== 'RCT') return 'Obturation quality applies to root canal treatment only';
  if (i.code === 'WEAR' && !inList(WEAR_TYPES, i.wear)) return 'Wear needs its type';
  if (i.wear !== undefined && i.code !== 'WEAR') return 'Wear type applies to wear only';
  if (i.note !== undefined && !(typeof i.note === 'string' && i.note.length <= 300))
    return 'Notes are limited to 300 characters';
  return null;
}

const MISSING_COMPATIBLE: readonly ItemCode[] = ['MISSING', 'IMPLANT', 'BRIDGE_PONTIC'];

/** Problems with a whole chart; empty when it can be saved. */
export function odontogramProblems(c: OdontogramContent): string[] {
  const p: string[] = [];
  if (!inList(DENTITIONS, c?.dentition)) return ['Choose the dentition'];
  if (!Array.isArray(c.teeth)) return ['The chart has no teeth list'];
  const seen = new Set<number>();
  for (const t of c.teeth) {
    const d = describe(t?.tooth);
    if (!isFdi(t?.tooth) || !d) {
      p.push(`${String(t?.tooth)} is not a tooth`);
      continue;
    }
    const at = `Tooth ${t.tooth}`;
    if (seen.has(t.tooth)) p.push(`${at} is listed twice`);
    seen.add(t.tooth);
    if (!PRIMARY_OK[c.dentition](d.dentition === 'primary'))
      p.push(`${at} is not part of the ${c.dentition.toLowerCase()} dentition`);
    if (t.mobility !== undefined && !inList(MOBILITY, t.mobility)) p.push(`${at}: mobility is 0–III`);
    if (t.notes !== undefined && !(typeof t.notes === 'string' && t.notes.length <= 500))
      p.push(`${at}: notes are limited to 500 characters`);
    if (!Array.isArray(t.items)) {
      p.push(`${at} has no items list`);
      continue;
    }
    const keys = new Set<string>();
    for (const i of t.items) {
      const prob = itemProblem(i);
      if (prob) p.push(`${at}: ${prob}`);
      const k = `${i.surface ?? ''}|${i.code}|${i.state}`;
      if (keys.has(k)) p.push(`${at}: ${CODE_LABELS[i.code] ?? i.code} is recorded twice`);
      keys.add(k);
    }
    const missing = t.items.some((i) => i.code === 'MISSING');
    if (missing && t.items.some((i) => !MISSING_COMPATIBLE.includes(i.code)))
      p.push(`${at} is missing — only an implant or a pontic can be recorded on it`);
  }
  return p;
}

// ── diff between two versions ────────────────────────────────────────────────

export interface ChartChange {
  tooth: number;
  surface: Surface | null;
  code: ItemCode | 'MOBILITY';
  kind: 'added' | 'removed' | 'changed';
  before: string | null;
  after: string | null;
}

/** A found item and its treatment are tracked apart; planned → completed is a change. */
const keyOf = (tooth: number, i: ChartItem) =>
  `${tooth}|${i.surface ?? ''}|${i.code}|${i.state === 'EXISTING' ? 'E' : 'T'}`;

/** What changed from `before` to `after`, tooth by tooth (FDI order), surface by surface. */
export function diffOdontograms(before: OdontogramContent | null, after: OdontogramContent): ChartChange[] {
  const index = (c: OdontogramContent | null) => {
    const m = new Map<string, { tooth: number; item: ChartItem }>();
    for (const t of c?.teeth ?? []) for (const i of t.items) m.set(keyOf(t.tooth, i), { tooth: t.tooth, item: i });
    return m;
  };
  const a = index(before);
  const b = index(after);
  const out: ChartChange[] = [];
  for (const [k, { tooth, item }] of b) {
    const prev = a.get(k);
    if (!prev)
      out.push({
        tooth,
        surface: item.surface ?? null,
        code: item.code,
        kind: 'added',
        before: null,
        after: itemText(item),
      });
    else if (itemText(prev.item) !== itemText(item))
      out.push({
        tooth,
        surface: item.surface ?? null,
        code: item.code,
        kind: 'changed',
        before: itemText(prev.item),
        after: itemText(item),
      });
  }
  for (const [k, { tooth, item }] of a)
    if (!b.has(k))
      out.push({
        tooth,
        surface: item.surface ?? null,
        code: item.code,
        kind: 'removed',
        before: itemText(item),
        after: null,
      });
  const mob = (c: OdontogramContent | null) => new Map((c?.teeth ?? []).map((t) => [t.tooth, t.mobility]));
  const ma = mob(before);
  const mb = mob(after);
  for (const tooth of new Set([...ma.keys(), ...mb.keys()])) {
    const x = ma.get(tooth);
    const y = mb.get(tooth);
    if (x !== y)
      out.push({
        tooth,
        surface: null,
        code: 'MOBILITY',
        kind: x === undefined ? 'added' : y === undefined ? 'removed' : 'changed',
        before: x === undefined ? null : `Mobility ${x}`,
        after: y === undefined ? null : `Mobility ${y}`,
      });
  }
  const order = (t: number) => {
    const q = Math.floor(t / 10);
    return q * 10 + (t % 10);
  };
  return out.sort(
    (x, y) =>
      order(x.tooth) - order(y.tooth) ||
      (x.surface ?? '').localeCompare(y.surface ?? '') ||
      x.code.localeCompare(y.code),
  );
}

/** Planned items by tooth (the treatment plan). */
export const plannedItems = (c: OdontogramContent | null): Array<{ tooth: number; item: ChartItem }> =>
  (c?.teeth ?? []).flatMap((t) =>
    t.items.filter((i) => i.state === 'PLANNED').map((item) => ({ tooth: t.tooth, item })),
  );

/** The chart carried into a new visit: findings and treatments stay; this visit's "completed" become existing. */
export function carryForward(c: OdontogramContent): OdontogramContent {
  return {
    dentition: c.dentition,
    teeth: c.teeth.map((t) => {
      const items: ChartItem[] = [];
      for (const i of t.items) {
        if (i.state !== 'COMPLETED') items.push(i);
        else if (i.code === 'EXTRACTION') items.push({ code: 'MISSING', state: 'EXISTING', reason: 'UNKNOWN' });
        else {
          // A restoration placed at this visit is carried forward as satisfactory (re-graded at review).
          items.push({ ...i, state: 'EXISTING', ...(i.code === 'RESTORATION' && { condition: 'SATISFACTORY' }) });
        }
      }
      // A tooth now missing keeps only what a missing tooth can carry.
      const missing = items.some((i) => i.code === 'MISSING');
      return { ...t, items: missing ? items.filter((i) => MISSING_COMPATIBLE.includes(i.code)) : items };
    }),
  };
}
