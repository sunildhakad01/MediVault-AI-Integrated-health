import { DERM_MAP } from '../diagrams/derm.ts';
import { SIDES, type Side } from '../diagrams/engine.ts';

// Dermatology (brief §7.2): lesion vocabulary, lesion observations (one per lesion per visit,
// the lesion's id stable across visits), bedside-sign results that never collapse "not
// tested" into "negative", and which scores a diagnosis context offers.

export const MORPHOLOGY = [
  'MACULE',
  'PATCH',
  'PAPULE',
  'PLAQUE',
  'NODULE',
  'VESICLE',
  'BULLA',
  'PUSTULE',
  'WHEAL',
  'CYST',
  'COMEDONE',
  'BURROW',
  'TELANGIECTASIA',
] as const;
export const SECONDARY = [
  'SCALE',
  'CRUST',
  'EROSION',
  'ULCER',
  'LICHENIFICATION',
  'EXCORIATION',
  'ATROPHY',
  'SCAR',
  'FISSURE',
] as const;
export const CONFIGURATION = [
  'SINGLE',
  'GROUPED',
  'LINEAR',
  'ANNULAR',
  'ARCUATE',
  'TARGET',
  'RETICULAR',
  'SERPIGINOUS',
  'DISCOID',
] as const;
export const DISTRIBUTION = [
  'LOCALISED',
  'GENERALISED',
  'SYMMETRICAL',
  'ASYMMETRICAL',
  'FLEXURAL',
  'EXTENSOR',
  'PHOTO_EXPOSED',
  'DERMATOMAL',
  'ACRAL',
  'FOLLICULAR',
] as const;
export const COLOUR = [
  'ERYTHEMATOUS',
  'SKIN_COLOURED',
  'HYPERPIGMENTED',
  'HYPOPIGMENTED',
  'DEPIGMENTED',
  'VIOLACEOUS',
  'YELLOW',
  'BROWN',
  'BLACK',
] as const;
export const BORDER = ['WELL_DEFINED', 'ILL_DEFINED', 'REGULAR', 'IRREGULAR'] as const;
export const SURFACE = ['SMOOTH', 'SCALY', 'VERRUCOUS', 'CRUSTED', 'UMBILICATED', 'ULCERATED'] as const;
export const COUNT_BANDS = ['1', '2-5', '6-20', '21-100', 'OVER_100'] as const;

/** Bedside signs named by the brief; others are recorded by name. */
export const BEDSIDE_SIGNS = ['NIKOLSKY', 'AUSPITZ', 'DARIER', 'DERMOGRAPHISM', 'DIASCOPY', 'OTHER'] as const;
/** "Not tested" is a result of its own — never stored as negative. */
export const SIGN_RESULTS = ['POSITIVE', 'NEGATIVE', 'NOT_TESTED'] as const;

export interface LesionObservation {
  view: string;
  region: string;
  side?: Side;
  x: number;
  y: number;
  morphology: (typeof MORPHOLOGY)[number];
  secondary?: Array<(typeof SECONDARY)[number]>;
  configuration?: (typeof CONFIGURATION)[number];
  distribution?: (typeof DISTRIBUTION)[number];
  lengthMm?: number;
  widthMm?: number;
  count?: (typeof COUNT_BANDS)[number];
  colour?: (typeof COLOUR)[number];
  border?: (typeof BORDER)[number];
  surface?: (typeof SURFACE)[number];
  induration?: boolean;
  warm?: boolean;
  tender?: boolean;
  notes?: string;
}

const inList = <T extends readonly string[]>(list: T, v: unknown): v is T[number] =>
  typeof v === 'string' && (list as readonly string[]).includes(v);
const unit = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;

/** Problems with a lesion observation (location, laterality invariant, morphology, sizes). */
export function lesionProblems(o: LesionObservation): string[] {
  const p: string[] = [];
  const region = DERM_MAP.regions.find((r) => r.id === o.region);
  if (!region) p.push('Choose the region on the body map');
  else {
    if (!region.views.includes(o.view)) p.push(`${region.label} is not on that view`);
    if (region.paired && !SIDES.includes(o.side as Side)) p.push(`${region.label} needs a side (left, right or both)`);
    if (!region.paired && o.side !== undefined) p.push(`${region.label} has no side`);
  }
  if (!unit(o.x) || !unit(o.y)) p.push('Pin the lesion on the map');
  if (!inList(MORPHOLOGY, o.morphology)) p.push('Choose the primary morphology');
  if (o.secondary !== undefined && (!Array.isArray(o.secondary) || !o.secondary.every((s) => inList(SECONDARY, s))))
    p.push('Secondary changes are not valid');
  for (const [k, list] of [
    ['configuration', CONFIGURATION],
    ['distribution', DISTRIBUTION],
    ['count', COUNT_BANDS],
    ['colour', COLOUR],
    ['border', BORDER],
    ['surface', SURFACE],
  ] as const)
    if (o[k] !== undefined && !inList(list, o[k])) p.push(`${k} is not one of the choices`);
  for (const k of ['lengthMm', 'widthMm'] as const) {
    const v = o[k];
    if (v !== undefined && !(typeof v === 'number' && v > 0 && v <= 1000)) p.push(`${k} must be 0.1–1000 mm`);
  }
  if (o.notes !== undefined && !(typeof o.notes === 'string' && o.notes.length <= 500))
    p.push('Notes are limited to 500 characters');
  return p;
}

// ── diagnosis contexts: which scores a visit offers ─────────────────────────

/**
 * ICD-10 categories that open a score (§7.2 "each score requires the diagnosis context it
 * belongs to"). Matched on the code's category prefix; pending terminology review.
 */
export const SCORE_CONTEXTS = {
  PSORIASIS: ['L40'],
  ATOPIC_DERMATITIS: ['L20'],
  HIDRADENITIS: ['L73.2'],
  ALOPECIA_AREATA: ['L63'],
  VITILIGO: ['L80'],
  MELASMA: ['L81.1'],
  URTICARIA: ['L50'],
} as const;
export type ScoreContext = keyof typeof SCORE_CONTEXTS;

/** Contexts present among a visit's diagnoses (primary, secondary or differential). */
export function dermContexts(diagnoses: unknown): ScoreContext[] {
  if (!Array.isArray(diagnoses)) return [];
  const codes = diagnoses
    .map((d) => (d && typeof d === 'object' ? (d as { icd10Code?: unknown }).icd10Code : undefined))
    .filter((c): c is string => typeof c === 'string');
  return (Object.keys(SCORE_CONTEXTS) as ScoreContext[]).filter((k) =>
    // A category matches itself and its subdivisions (L40 → L40, L40.0 …; L73.2 → L73.2).
    SCORE_CONTEXTS[k].some((prefix) =>
      codes.some((c) => c === prefix || c.startsWith(prefix.includes('.') ? prefix : `${prefix}.`)),
    ),
  );
}

// ── isotretinoin requirements (Dermatology Rx) ───────────────────────────────

export const REPRODUCTIVE_POTENTIAL = ['YES', 'NO', 'NOT_APPLICABLE'] as const;
export const PREGNANCY_STATUS = ['NOT_PREGNANT', 'PREGNANT', 'UNKNOWN'] as const;

export interface IsotretinoinFacts {
  reproductivePotential: (typeof REPRODUCTIVE_POTENTIAL)[number] | null;
  pregnancyStatus: (typeof PREGNANCY_STATUS)[number] | null;
  baselineLabsConfirmed: boolean;
}

/** The isotretinoin facts recorded in a dermatology encounter's values. */
export const isotretinoinFacts = (values: Readonly<Record<string, unknown>>): IsotretinoinFacts => ({
  reproductivePotential: inList(REPRODUCTIVE_POTENTIAL, values['derm.reproductivePotential'])
    ? (values['derm.reproductivePotential'] as IsotretinoinFacts['reproductivePotential'])
    : null,
  pregnancyStatus: inList(PREGNANCY_STATUS, values['derm.pregnancyStatus'])
    ? (values['derm.pregnancyStatus'] as IsotretinoinFacts['pregnancyStatus'])
    : null,
  baselineLabsConfirmed: values['derm.isotretinoinLabsConfirmed'] === true,
});

// ── patient advice printed on the Dermatology Rx ─────────────────────────────

export const ADVICE_SECTIONS = [
  ['skincare', 'Skin care'],
  ['sunscreen', 'Sun protection'],
  ['bathing', 'Bathing'],
  ['moisturisation', 'Moisturising'],
  ['triggers', 'Triggers to avoid'],
  ['warningSigns', 'When to seek help'],
] as const;
export type AdviceKey = (typeof ADVICE_SECTIONS)[number][0];
/** The advice recorded in the encounter (field `derm.advice.<key>`). */
export const adviceOf = (values: Readonly<Record<string, unknown>>): Partial<Record<AdviceKey, string>> =>
  Object.fromEntries(
    ADVICE_SECTIONS.map(([k]) => [k, values[`derm.advice.${k}`]]).filter(
      ([, v]) => typeof v === 'string' && (v as string).trim(),
    ),
  ) as Partial<Record<AdviceKey, string>>;

// ── regions as used outside the map (procedures, application sites) ─────────

/** Map regions with a side (left / right / both) and those without. */
export const PAIRED_REGIONS: readonly string[] = DERM_MAP.regions.filter((r) => r.paired).map((r) => r.id);
export const UNPAIRED_REGIONS: readonly string[] = DERM_MAP.regions.filter((r) => !r.paired).map((r) => r.id);
export const REGION_IDS: readonly string[] = DERM_MAP.regions.map((r) => r.id);

export interface ApplicationSite {
  region: string;
  side?: Side;
}
/** Where a topical goes: a map region, with a side exactly when the region is paired. */
export function siteProblem(s: ApplicationSite): string | null {
  const region = DERM_MAP.regions.find((r) => r.id === s.region);
  if (!region) return 'Choose the application site on the body map';
  if (region.paired && !SIDES.includes(s.side as Side)) return `${region.label} needs a side (left, right or both)`;
  if (!region.paired && s.side !== undefined) return `${region.label} has no side`;
  return null;
}
export const applicationSiteLabel = (s: ApplicationSite): string => {
  const label = DERM_MAP.regions.find((r) => r.id === s.region)?.label ?? s.region;
  return s.side ? `${label} (${s.side === 'BILATERAL' ? 'both' : s.side.toLowerCase()})` : label;
};

// ── procedures ───────────────────────────────────────────────────────────────

export const PROCEDURES = [
  'CRYOTHERAPY',
  'ELECTROCAUTERY',
  'CHEMICAL_PEEL',
  'INTRALESIONAL_INJECTION',
  'LASER',
  'BIOPSY',
  'OTHER',
] as const;
export const BIOPSY_TYPES = ['PUNCH', 'SHAVE', 'INCISIONAL', 'EXCISIONAL'] as const;

/** VASI body regions (hand units per region). */
export const VASI_REGIONS = ['HANDS', 'UPPER_LIMBS', 'TRUNK', 'LOWER_LIMBS', 'FEET', 'HEAD_NECK'] as const;
export const VASI_DEPIGMENTATION = ['0', '0.1', '0.25', '0.5', '0.75', '0.9', '1'] as const;
export const MASI_AREAS = [
  ['Forehead', 'forehead'],
  ['RightMalar', 'right malar'],
  ['LeftMalar', 'left malar'],
  ['Chin', 'chin'],
] as const;

/** Scores a follow-up can plan to reassess. */
export const FOLLOW_UP_SCORES = [
  'PASI',
  'EASI',
  'SCORAD',
  'BSA',
  'IHS4',
  'SALT',
  'VASI',
  'MASI',
  'NAPSI',
  'UAS7',
] as const;
