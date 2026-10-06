import { fail, invalid, ok, type CalcMeta, type CalcResult } from './core.ts';

// Dentistry calculators — brief §8.2 "Dentistry" and §8.4 (local anaesthetic hard stop).
// Periodontal stage/grade are SUGGESTIONS: the diagnosis is always confirmed by the clinician.

export const DMFT: CalcMeta = {
  id: 'dmft',
  version: 1,
  outputUnit: '{teeth}',
  reference: 'Decayed + Missing (caries) + Filled teeth',
};
export function dmft(
  t: { decayed: number; missingDueToCaries: number; filled: number },
  dentition: 'permanent' | 'primary' = 'permanent',
): CalcResult<number> {
  const max = dentition === 'primary' ? 20 : 32;
  const bad = invalid({
    decayed: [t?.decayed, 0, max],
    missing: [t?.missingDueToCaries, 0, max],
    filled: [t?.filled, 0, max],
  });
  if (bad) return fail(bad);
  const total = t.decayed + t.missingDueToCaries + t.filled;
  if (!Number.isInteger(total)) return fail('tooth counts must be whole numbers');
  if (total > max) return fail(`more than ${max} teeth counted`);
  return ok(total);
}

export const CAL: CalcMeta = {
  id: 'cal',
  version: 1,
  outputUnit: 'mm',
  reference: 'CAL = PD + recession (recession < 0 when the margin is coronal to the CEJ)',
};
export function clinicalAttachmentLoss(probingDepthMm: number, recessionMm: number): CalcResult<number> {
  const bad = invalid({ 'probing depth': [probingDepthMm, 0, 20], recession: [recessionMm, -10, 20] });
  if (bad) return fail(bad);
  return ok(probingDepthMm + recessionMm);
}

function percent(positive: number, examined: number, what: string): CalcResult<number> {
  const bad = invalid({ [`${what} positive`]: [positive, 0, 1000], [`${what} examined`]: [examined, 1, 1000] });
  if (bad) return fail(bad);
  if (positive > examined) return fail(`more ${what} positive than examined`);
  return ok((positive / examined) * 100);
}
export const BOP_PCT: CalcMeta = {
  id: 'bop_pct',
  version: 1,
  outputUnit: '%',
  reference: 'Sites BOP+ ÷ sites examined × 100',
};
export const bopPct = (sitesBleeding: number, sitesExamined: number) => percent(sitesBleeding, sitesExamined, 'sites');
export const PLAQUE_PCT: CalcMeta = {
  id: 'plaque_pct',
  version: 1,
  outputUnit: '%',
  reference: "O'Leary plaque index",
};
export const plaquePct = (surfacesWithPlaque: number, surfacesExamined: number) =>
  percent(surfacesWithPlaque, surfacesExamined, 'surfaces');

export type PerioGrade = 'A' | 'B' | 'C';
const GRADE_ORDER: PerioGrade[] = ['A', 'B', 'C'];
const atLeast = (g: PerioGrade, min: PerioGrade): PerioGrade =>
  GRADE_ORDER.indexOf(g) >= GRADE_ORDER.indexOf(min) ? g : min;

export const PERIO_GRADE_SUGGESTION: CalcMeta = {
  id: 'perio_grade_suggestion',
  version: 1,
  outputUnit: 'grade',
  reference: 'Tonetti 2018 (2017 AAP/EFP)',
};
export function perioGradeSuggestion(input: {
  boneLossPercent: number;
  ageYears: number;
  cigarettesPerDay: number;
  /** HbA1c in %, only for patients with diabetes; null otherwise. */
  diabeticHbA1cPercent: number | null;
}): CalcResult<PerioGrade> {
  const bad = invalid({
    'bone loss %': [input.boneLossPercent, 0, 100],
    age: [input.ageYears, 1, 120],
    'cigarettes/day': [input.cigarettesPerDay, 0, 200],
  });
  if (bad) return fail(bad);
  const ratio = input.boneLossPercent / input.ageYears;
  let grade: PerioGrade = ratio < 0.25 ? 'A' : ratio <= 1 ? 'B' : 'C';
  if (input.cigarettesPerDay > 0) grade = atLeast(grade, input.cigarettesPerDay >= 10 ? 'C' : 'B');
  if (input.diabeticHbA1cPercent !== null) {
    const badA = invalid({ HbA1c: [input.diabeticHbA1cPercent, 3, 20] });
    if (badA) return fail(badA);
    grade = atLeast(grade, input.diabeticHbA1cPercent >= 7 ? 'C' : 'B');
  }
  return ok(grade);
}

export type PerioStage = 'I' | 'II' | 'III' | 'IV';
const STAGE_ORDER: PerioStage[] = ['I', 'II', 'III', 'IV'];
export const PERIO_STAGE_SUGGESTION: CalcMeta = {
  id: 'perio_stage_suggestion',
  version: 1,
  outputUnit: 'stage',
  reference: 'Tonetti 2018 (2017 AAP/EFP)',
};
/** Highest of the CAL, radiographic bone loss and tooth-loss criteria; complexity factors are left to the clinician. */
export function perioStageSuggestion(input: {
  worstInterdentalCalMm: number;
  boneLossPercent: number;
  teethLostToPeriodontitis: number;
}): CalcResult<PerioStage> {
  const bad = invalid({
    'interdental CAL': [input.worstInterdentalCalMm, 0, 20],
    'bone loss %': [input.boneLossPercent, 0, 100],
    'teeth lost': [input.teethLostToPeriodontitis, 0, 32],
  });
  if (bad) return fail(bad);
  if (input.worstInterdentalCalMm < 1) return fail('no interdental attachment loss: staging does not apply');
  const byCal: PerioStage = input.worstInterdentalCalMm <= 2 ? 'I' : input.worstInterdentalCalMm <= 4 ? 'II' : 'III';
  const byBone: PerioStage = input.boneLossPercent < 15 ? 'I' : input.boneLossPercent <= 33 ? 'II' : 'III';
  const byLoss: PerioStage = input.teethLostToPeriodontitis >= 5 ? 'IV' : 'I';
  return ok([byCal, byBone, byLoss].reduce((a, b) => (STAGE_ORDER.indexOf(b) > STAGE_ORDER.indexOf(a) ? b : a)));
}

// ── Local anaesthetic (brief §8.4) ──────────────────────────────────────────

export interface LaAgent {
  id: string;
  label: string;
  /** Concentration in %; mg/mL = % × 10. */
  concentrationPercent: number;
  mgPerKg: number;
  absoluteMaxMg: number;
}

/**
 * Seeded from brief §8.4 only — PENDING CLINICAL REVIEW (a reviewer may make them stricter,
 * never looser). Agents not in the table are not added.
 */
export const LA_LIMITS = {
  reviewedBy: null as string | null,
  reviewedAt: null as string | null,
  reference: 'Malamed SF, Handbook of Local Anesthesia (MRD table) and product labelling — confirm before pilot',
  agents: [
    {
      id: 'lidocaine_2_plain',
      label: 'Lidocaine (lignocaine) 2 % plain',
      concentrationPercent: 2,
      mgPerKg: 4.4,
      absoluteMaxMg: 300,
    },
    {
      id: 'lidocaine_2_adrenaline',
      label: 'Lidocaine 2 % with adrenaline',
      concentrationPercent: 2,
      mgPerKg: 7.0,
      absoluteMaxMg: 500,
    },
    {
      id: 'articaine_4_adrenaline',
      label: 'Articaine 4 % with adrenaline',
      concentrationPercent: 4,
      mgPerKg: 7.0,
      absoluteMaxMg: 500,
    },
    {
      id: 'mepivacaine_3_plain',
      label: 'Mepivacaine 3 % plain',
      concentrationPercent: 3,
      mgPerKg: 6.6,
      absoluteMaxMg: 400,
    },
    {
      id: 'mepivacaine_2_vasoconstrictor',
      label: 'Mepivacaine 2 % with vasoconstrictor',
      concentrationPercent: 2,
      mgPerKg: 6.6,
      absoluteMaxMg: 400,
    },
    {
      id: 'prilocaine_4',
      label: 'Prilocaine 4 % (plain or with vasoconstrictor)',
      concentrationPercent: 4,
      mgPerKg: 8.0,
      absoluteMaxMg: 600,
    },
    {
      id: 'bupivacaine_0_5_adrenaline',
      label: 'Bupivacaine 0.5 % with adrenaline',
      concentrationPercent: 0.5,
      mgPerKg: 1.3,
      absoluteMaxMg: 90,
    },
  ] as const satisfies readonly LaAgent[],
};
export type LaAgentId = (typeof LA_LIMITS.agents)[number]['id'];

export const LA_CHECK: CalcMeta = { id: 'la_total_mg', version: 1, outputUnit: 'mg', reference: LA_LIMITS.reference };

export type LaStatus = 'ok' | 'warning' | 'hard_stop';
/**
 * Total dose of one agent across cartridges (volume entered per cartridge, never assumed)
 * against min(mg/kg × weight, absolute max). ≥ 80 % → warning; > 100 % → hard stop with
 * no override (brief §7.3).
 */
export function laCheck(input: {
  agentId: LaAgentId;
  cartridgeVolumesMl: readonly number[];
  weightKg: number;
}): CalcResult<{
  totalMg: number;
  maxMg: number;
  percentOfMax: number;
  status: LaStatus;
  pendingClinicalReview: boolean;
}> {
  const agent = LA_LIMITS.agents.find((a) => a.id === input.agentId);
  if (!agent) return fail('unknown local anaesthetic agent');
  const badW = invalid({ weight: [input.weightKg, 2, 300] });
  if (badW) return fail(badW);
  if (!Array.isArray(input.cartridgeVolumesMl) || input.cartridgeVolumesMl.length === 0)
    return fail('at least one cartridge volume is required');
  const badV = invalid(
    Object.fromEntries(input.cartridgeVolumesMl.map((v, i) => [`cartridge ${i + 1} volume`, [v, 0.1, 20]])),
  );
  if (badV) return fail(badV);
  const mgPerMl = agent.concentrationPercent * 10;
  const totalMg = input.cartridgeVolumesMl.reduce((s, v) => s + v * mgPerMl, 0);
  const maxMg = Math.min(agent.mgPerKg * input.weightKg, agent.absoluteMaxMg);
  const percentOfMax = (totalMg / maxMg) * 100;
  return ok({
    totalMg,
    maxMg,
    percentOfMax,
    status: percentOfMax > 100 ? 'hard_stop' : percentOfMax >= 80 ? 'warning' : 'ok',
    pendingClinicalReview: LA_LIMITS.reviewedBy === null,
  });
}
