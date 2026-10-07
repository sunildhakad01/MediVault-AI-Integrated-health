import { describe, isFdi } from './notation.ts';
import {
  clinicalAttachmentLoss,
  perioGradeSuggestion,
  perioStageSuggestion,
  PERIO_GRADE_SUGGESTION,
  PERIO_STAGE_SUGGESTION,
} from '../calc/dentistry.ts';

// Periodontal chart (brief §7.3): six sites per tooth — probing depth, recession (+ recession,
// − overgrowth), bleeding, suppuration, plaque — and per tooth Miller mobility, Glickman
// furcation per entrance, keratinised width and phenotype. CAL = PD + recession (P2). The
// summary gives full-mouth BOP % and plaque %, a sextant roll-up and the worst interdental
// CAL that the 2017 AAP/EFP stage suggestion needs (the clinician confirms the diagnosis).

export const SITES = ['MB', 'B', 'DB', 'ML', 'L', 'DL'] as const;
export type Site = (typeof SITES)[number];
/** Interdental sites (mesial and distal), used for staging. */
export const INTERDENTAL: readonly Site[] = ['MB', 'DB', 'ML', 'DL'];
export const FURCATION_GRADES = [0, 1, 2, 3, 4] as const;
export const PHENOTYPES = ['THIN', 'THICK'] as const;

export interface PerioSite {
  pd?: number;
  rec?: number;
  bop?: boolean;
  supp?: boolean;
  plaque?: boolean;
}
export interface PerioTooth {
  tooth: number;
  missing?: boolean;
  sites: Partial<Record<Site, PerioSite>>;
  mobility?: 0 | 1 | 2 | 3;
  /** Glickman grade per furcation entrance. */
  furcation?: Partial<Record<FurcationEntrance, (typeof FURCATION_GRADES)[number]>>;
  keratinisedMm?: number;
  phenotype?: (typeof PHENOTYPES)[number];
}
export interface PerioChart {
  teeth: PerioTooth[];
}

export type FurcationEntrance = 'B' | 'L' | 'MP' | 'DP';
/** Furcation entrances by tooth: upper molars B / MP / DP, upper first premolars MP / DP, lower molars B / L. */
export function furcationEntrances(fdi: number): readonly FurcationEntrance[] {
  const d = describe(fdi);
  if (!d || d.dentition === 'primary') return [];
  const upper = d.quadrant === 'UR' || d.quadrant === 'UL';
  if (d.position >= 6) return upper ? ['B', 'MP', 'DP'] : ['B', 'L'];
  if (upper && d.position === 4) return ['MP', 'DP'];
  return [];
}

const num = (v: unknown, min: number, max: number) =>
  typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;

export function perioProblems(c: PerioChart): string[] {
  const p: string[] = [];
  if (!Array.isArray(c?.teeth)) return ['The chart has no teeth list'];
  const seen = new Set<number>();
  for (const t of c.teeth) {
    if (!isFdi(t?.tooth)) {
      p.push(`${String(t?.tooth)} is not a tooth`);
      continue;
    }
    const at = `Tooth ${t.tooth}`;
    if (seen.has(t.tooth)) p.push(`${at} is listed twice`);
    seen.add(t.tooth);
    for (const [s, v] of Object.entries(t.sites ?? {})) {
      if (!SITES.includes(s as Site)) {
        p.push(`${at}: ${s} is not a probing site`);
        continue;
      }
      if (t.missing && v && Object.keys(v).length) p.push(`${at} is missing — no site readings`);
      if (v?.pd !== undefined && !(num(v.pd, 0, 15) && Number.isInteger(v.pd)))
        p.push(`${at} ${s}: probing depth is 0–15 mm`);
      if (v?.rec !== undefined && !(num(v.rec, -10, 15) && Number.isInteger(v.rec)))
        p.push(`${at} ${s}: recession is −10 to 15 mm`);
      for (const k of ['bop', 'supp', 'plaque'] as const)
        if (v?.[k] !== undefined && typeof v[k] !== 'boolean') p.push(`${at} ${s}: ${k} is yes or no`);
    }
    if (t.mobility !== undefined && ![0, 1, 2, 3].includes(t.mobility)) p.push(`${at}: mobility is 0–III`);
    const allowed = furcationEntrances(t.tooth);
    for (const [e, g] of Object.entries(t.furcation ?? {})) {
      if (!allowed.includes(e as FurcationEntrance)) p.push(`${at} has no ${e} furcation entrance`);
      else if (!(FURCATION_GRADES as readonly number[]).includes(g as number))
        p.push(`${at} ${e}: furcation grade is 0–IV`);
    }
    if (t.keratinisedMm !== undefined && !num(t.keratinisedMm, 0, 15)) p.push(`${at}: keratinised width is 0–15 mm`);
    if (t.phenotype !== undefined && !PHENOTYPES.includes(t.phenotype)) p.push(`${at}: phenotype is thin or thick`);
  }
  return p;
}

/** Sextants: 18–14, 13–23, 24–28, 38–34, 33–43, 44–48 (primary teeth by the same arches). */
export const SEXTANTS = ['S1', 'S2', 'S3', 'S4', 'S5', 'S6'] as const;
export const SEXTANT_LABELS: Record<(typeof SEXTANTS)[number], string> = {
  S1: 'Upper right (18–14)',
  S2: 'Upper anterior (13–23)',
  S3: 'Upper left (24–28)',
  S4: 'Lower left (38–34)',
  S5: 'Lower anterior (33–43)',
  S6: 'Lower right (44–48)',
};
export function sextantOf(fdi: number): (typeof SEXTANTS)[number] | null {
  const d = describe(fdi);
  if (!d) return null;
  const anterior = d.dentition === 'permanent' ? d.position <= 3 : d.position <= 3;
  if (d.quadrant === 'UR') return anterior ? 'S2' : 'S1';
  if (d.quadrant === 'UL') return anterior ? 'S2' : 'S3';
  if (d.quadrant === 'LL') return anterior ? 'S5' : 'S4';
  return anterior ? 'S5' : 'S6';
}

export interface SextantSummary {
  sextant: (typeof SEXTANTS)[number];
  label: string;
  teeth: number;
  worstPdMm: number | null;
  worstCalMm: number | null;
  bleeding: boolean;
  furcation: boolean;
}
export interface PerioSummary {
  teethCharted: number;
  sitesProbed: number;
  bopPct: number | null;
  plaquePct: number | null;
  sitesPd4Plus: number;
  sitesPd6Plus: number;
  worstInterdentalCalMm: number | null;
  sextants: SextantSummary[];
  /** CAL per tooth and site (only where PD and recession are both recorded). */
  cal: Array<{ tooth: number; site: Site; calMm: number }>;
}

const round1 = (v: number) => Math.round(v * 10) / 10;

export function perioSummary(c: PerioChart): PerioSummary {
  const teeth = (c.teeth ?? []).filter((t) => !t.missing);
  let probed = 0;
  let bleeding = 0;
  let bopRecorded = 0;
  let plaque = 0;
  let plaqueRecorded = 0;
  let pd4 = 0;
  let pd6 = 0;
  let worstInter: number | null = null;
  const cal: PerioSummary['cal'] = [];
  const sx = new Map<string, SextantSummary>(
    SEXTANTS.map((s) => [
      s,
      {
        sextant: s,
        label: SEXTANT_LABELS[s],
        teeth: 0,
        worstPdMm: null,
        worstCalMm: null,
        bleeding: false,
        furcation: false,
      },
    ]),
  );
  for (const t of teeth) {
    const s = sx.get(sextantOf(t.tooth) ?? '');
    if (s) s.teeth++;
    if (s && Object.values(t.furcation ?? {}).some((g) => (g ?? 0) > 0)) s.furcation = true;
    for (const site of SITES) {
      const v = t.sites?.[site];
      if (!v) continue;
      if (typeof v.pd === 'number') {
        probed++;
        if (v.pd >= 4) pd4++;
        if (v.pd >= 6) pd6++;
        if (s) s.worstPdMm = Math.max(s.worstPdMm ?? 0, v.pd);
      }
      if (typeof v.bop === 'boolean' || typeof v.pd === 'number') {
        bopRecorded++;
        if (v.bop) {
          bleeding++;
          if (s) s.bleeding = true;
        }
      }
      if (typeof v.plaque === 'boolean' || typeof v.pd === 'number') {
        plaqueRecorded++;
        if (v.plaque) plaque++;
      }
      if (typeof v.pd === 'number' && typeof v.rec === 'number') {
        const r = clinicalAttachmentLoss(v.pd, v.rec);
        if (r.ok) {
          cal.push({ tooth: t.tooth, site, calMm: r.value });
          if (s) s.worstCalMm = Math.max(s.worstCalMm ?? 0, r.value);
          if (INTERDENTAL.includes(site)) worstInter = Math.max(worstInter ?? 0, r.value);
        }
      }
    }
  }
  return {
    teethCharted: teeth.length,
    sitesProbed: probed,
    bopPct: bopRecorded ? round1((bleeding / bopRecorded) * 100) : null,
    plaquePct: plaqueRecorded ? round1((plaque / plaqueRecorded) * 100) : null,
    sitesPd4Plus: pd4,
    sitesPd6Plus: pd6,
    worstInterdentalCalMm: worstInter,
    sextants: [...sx.values()],
    cal,
  };
}

export interface PerioSuggestion {
  value: string | null;
  reason: string;
  calc: string;
}

/**
 * Suggested 2017 AAP/EFP stage and grade (P2) from the chart's summary and the visit's values
 * (radiographic bone loss, teeth lost, current cigarettes, HbA1c when diabetic) — the same in the
 * browser and the API. Suggestions only: the clinician records the diagnosis.
 */
export function perioSuggestions(
  summary: Pick<PerioSummary, 'worstInterdentalCalMm'> | null,
  v: Readonly<Record<string, unknown>>,
  ageYears: number | null,
): { stage: PerioSuggestion; grade: PerioSuggestion } {
  const bone = typeof v['dental.boneLossPercent'] === 'number' ? (v['dental.boneLossPercent'] as number) : null;
  const lost = typeof v['dental.teethLostPerio'] === 'number' ? (v['dental.teethLostPerio'] as number) : null;
  const stageCalc = `calc:${PERIO_STAGE_SUGGESTION.id}@${PERIO_STAGE_SUGGESTION.version}`;
  const gradeCalc = `calc:${PERIO_GRADE_SUGGESTION.id}@${PERIO_GRADE_SUGGESTION.version}`;
  let stage: PerioSuggestion = {
    value: null,
    reason: 'Needs the chart, radiographic bone loss and teeth lost to periodontitis',
    calc: stageCalc,
  };
  if (summary?.worstInterdentalCalMm != null && bone !== null && lost !== null) {
    const r = perioStageSuggestion({
      worstInterdentalCalMm: summary.worstInterdentalCalMm,
      boneLossPercent: bone,
      teethLostToPeriodontitis: lost,
    });
    stage = r.ok
      ? {
          value: r.value,
          reason: `Worst interdental CAL ${summary.worstInterdentalCalMm} mm, bone loss ${bone} %, ${lost} teeth lost (complexity factors are yours to add)`,
          calc: stageCalc,
        }
      : { value: null, reason: r.reason, calc: stageCalc };
  }
  let grade: PerioSuggestion = {
    value: null,
    reason: 'Needs radiographic bone loss and the patient’s age',
    calc: gradeCalc,
  };
  if (bone !== null && ageYears !== null) {
    const habits = (Array.isArray(v['dental.habits']) ? v['dental.habits'] : []) as Array<Record<string, unknown>>;
    const cigarettes = habits
      .filter((h) => h.product === 'CIGARETTES' && h.status === 'CURRENT')
      .reduce((n, h) => n + (typeof h.perDay === 'number' ? h.perDay : 0), 0);
    const hba1c =
      v['dental.diabetes'] === 'YES' && typeof v['dental.hba1c'] === 'number' ? (v['dental.hba1c'] as number) : null;
    const r = perioGradeSuggestion({
      boneLossPercent: bone,
      ageYears,
      cigarettesPerDay: cigarettes,
      diabeticHbA1cPercent: hba1c,
    });
    grade = r.ok
      ? {
          value: r.value,
          reason: `Bone loss ${bone} % at ${ageYears} years; ${cigarettes} cigarettes a day${hba1c !== null ? `; HbA1c ${hba1c} %` : ''} (bidi and smokeless tobacco are not graded by this rule)`,
          calc: gradeCalc,
        }
      : { value: null, reason: r.reason, calc: gradeCalc };
  }
  return { stage, grade };
}
