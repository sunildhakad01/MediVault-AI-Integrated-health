import { isFdi } from './notation.ts';
import { SURFACES, type Surface } from './odontogram.ts';
import { LA_LIMITS, laCheck, type LaAgentId, type LaStatus } from '../calc/dentistry.ts';

// Dental procedures (brief §7.3): the procedure core — teeth and surfaces, local anaesthetic
// (agent, adrenaline ratio, cartridges × cartridge volume, technique), rubber dam, operator,
// consent reference — plus the fields of its type only. Local anaesthetic is checked for the
// whole visit: each agent's total against min(mg/kg × weight, absolute max) from §8.4, agents
// combined as fractions of their maxima; above the maximum is a hard stop with no override,
// 80 % or more a warning.

export const PROCEDURE_TYPES = [
  'EXTRACTION',
  'RESTORATION',
  'ROOT_CANAL',
  'CROWN',
  'BRIDGE',
  'IMPLANT',
  'SCALING_ROOT_PLANING',
  'PERIO_SURGERY',
  'ORTHODONTIC_VISIT',
  'PROSTHODONTIC_STAGE',
  'ORAL_SURGERY',
] as const;
export type ProcedureType = (typeof PROCEDURE_TYPES)[number];
export const PROCEDURE_LABELS: Record<ProcedureType, string> = {
  EXTRACTION: 'Extraction',
  RESTORATION: 'Restoration',
  ROOT_CANAL: 'Root canal treatment',
  CROWN: 'Crown',
  BRIDGE: 'Bridge',
  IMPLANT: 'Implant',
  SCALING_ROOT_PLANING: 'Scaling and root planing',
  PERIO_SURGERY: 'Periodontal surgery',
  ORTHODONTIC_VISIT: 'Orthodontic visit',
  PROSTHODONTIC_STAGE: 'Prosthodontic stage',
  ORAL_SURGERY: 'Oral surgery',
};

/** One detail field of a procedure type. */
export interface DetailField {
  id: string;
  label: string;
  kind: 'enum' | 'multi' | 'text' | 'number' | 'boolean' | 'teeth';
  values?: readonly string[];
  min?: number;
  max?: number;
  unit?: string;
  required?: boolean;
}
const e = (id: string, label: string, values: readonly string[], required = false): DetailField => ({
  id,
  label,
  kind: 'enum',
  values,
  required,
});
const t = (id: string, label: string, required = false): DetailField => ({ id, label, kind: 'text', required });
const n = (id: string, label: string, min: number, max: number, unit?: string, required = false): DetailField => ({
  id,
  label,
  kind: 'number',
  min,
  max,
  ...(unit && { unit }),
  required,
});
const b = (id: string, label: string): DetailField => ({ id, label, kind: 'boolean' });

const MATERIAL = [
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
];

/** Which fields each procedure type shows (and requires). */
export const PROCEDURE_DETAILS: Record<ProcedureType, readonly DetailField[]> = {
  EXTRACTION: [
    e('technique', 'Technique', ['SIMPLE', 'SURGICAL'], true),
    b('sutures', 'Sutures placed'),
    t('haemostasis', 'Haemostasis'),
    t('complications', 'Complications'),
  ],
  RESTORATION: [
    e('material', 'Material', MATERIAL, true),
    e('cavityClass', "Cavity class (Black's)", ['I', 'II', 'III', 'IV', 'V', 'VI']),
    t('shade', 'Shade'),
    e('liner', 'Liner / base', ['NONE', 'CALCIUM_HYDROXIDE', 'GIC', 'MTA', 'OTHER']),
  ],
  ROOT_CANAL: [
    e('stage', 'Stage', ['ACCESS_OPENING', 'CLEANING_SHAPING', 'OBTURATION', 'RETREATMENT'], true),
    n('canals', 'Canals found', 1, 6),
    t('workingLengths', 'Working lengths'),
    t('irrigant', 'Irrigant'),
    e('obturation', 'Obturation technique', [
      'LATERAL_CONDENSATION',
      'WARM_VERTICAL',
      'SINGLE_CONE',
      'CARRIER_BASED',
      'OTHER',
    ]),
    e('obturationQuality', 'Obturation quality', ['ADEQUATE', 'SHORT', 'OVEREXTENDED', 'VOIDS']),
    t('intracanalMedicament', 'Intracanal medicament'),
  ],
  CROWN: [
    e('stage', 'Stage', ['PREPARATION', 'IMPRESSION', 'TEMPORARY', 'TRY_IN', 'CEMENTATION'], true),
    e('material', 'Material', MATERIAL, true),
    t('cement', 'Cement'),
    t('shade', 'Shade'),
  ],
  BRIDGE: [
    e('stage', 'Stage', ['PREPARATION', 'IMPRESSION', 'TEMPORARY', 'TRY_IN', 'CEMENTATION'], true),
    { id: 'abutments', label: 'Abutment teeth', kind: 'teeth', required: true },
    { id: 'pontics', label: 'Pontic teeth', kind: 'teeth', required: true },
    e('material', 'Material', MATERIAL, true),
  ],
  IMPLANT: [
    e('stage', 'Stage', ['PLACEMENT', 'SECOND_STAGE', 'ABUTMENT', 'RESTORATION'], true),
    t('system', 'Implant system'),
    n('diameterMm', 'Diameter', 2, 8, 'mm'),
    n('lengthMm', 'Length', 4, 20, 'mm'),
    n('torqueNcm', 'Insertion torque', 5, 100, 'Ncm'),
    e('graft', 'Bone graft', ['NONE', 'AUTOGENOUS', 'ALLOGRAFT', 'XENOGRAFT', 'ALLOPLAST']),
  ],
  SCALING_ROOT_PLANING: [
    { id: 'quadrants', label: 'Quadrants', kind: 'multi', values: ['UR', 'UL', 'LL', 'LR'], required: true },
    e('instrumentation', 'Instrumentation', ['HAND', 'ULTRASONIC', 'BOTH']),
  ],
  PERIO_SURGERY: [
    e(
      'kind',
      'Surgery',
      ['FLAP_DEBRIDEMENT', 'GINGIVECTOMY', 'CROWN_LENGTHENING', 'GRAFT_SOFT_TISSUE', 'REGENERATIVE', 'OTHER'],
      true,
    ),
    t('materials', 'Materials used'),
    b('sutures', 'Sutures placed'),
  ],
  ORTHODONTIC_VISIT: [
    e('appliance', 'Appliance', ['FIXED', 'REMOVABLE', 'ALIGNERS', 'FUNCTIONAL', 'RETAINER'], true),
    t('adjustments', 'Adjustments / wires'),
    e('angleClass', 'Angle class', ['I', 'II_DIV_1', 'II_DIV_2', 'III']),
  ],
  PROSTHODONTIC_STAGE: [
    e(
      'prosthesis',
      'Prosthesis',
      ['COMPLETE_DENTURE', 'REMOVABLE_PARTIAL_DENTURE', 'OVERDENTURE', 'IMPLANT_SUPPORTED'],
      true,
    ),
    e(
      'stage',
      'Stage',
      ['PRIMARY_IMPRESSION', 'SECONDARY_IMPRESSION', 'JAW_RELATION', 'TRY_IN', 'INSERTION', 'REVIEW'],
      true,
    ),
    e('kennedyClass', 'Kennedy class', ['I', 'II', 'III', 'IV']),
  ],
  ORAL_SURGERY: [
    t('procedure', 'Procedure', true),
    b('biopsy', 'Biopsy taken'),
    b('sutures', 'Sutures placed'),
    t('complications', 'Complications'),
  ],
};

export const LA_TECHNIQUES = ['INFILTRATION', 'NERVE_BLOCK', 'INTRALIGAMENTARY', 'INTRAOSSEOUS', 'OTHER'] as const;

export interface LaRecord {
  agentId: LaAgentId;
  /** e.g. "1:100,000"; recorded as written on the cartridge. */
  adrenalineRatio?: string;
  cartridges: number;
  cartridgeVolumeMl: number;
  technique: (typeof LA_TECHNIQUES)[number];
}
export interface ProcedureRecord {
  type: ProcedureType;
  teeth: number[];
  surfaces?: Surface[];
  la?: LaRecord;
  rubberDam?: boolean;
  operator: string;
  consentReference: string;
  detail: Record<string, unknown>;
  notes?: string;
}

const AGENT_IDS = LA_LIMITS.agents.map((a) => a.id) as readonly string[];

/** Problems with one procedure record (core and the fields of its type). */
export function procedureProblems(p: ProcedureRecord): string[] {
  const out: string[] = [];
  const fields = PROCEDURE_DETAILS[p?.type];
  if (!fields) return ['Choose the procedure'];
  const needsTeeth = !['SCALING_ROOT_PLANING', 'ORTHODONTIC_VISIT', 'PROSTHODONTIC_STAGE', 'ORAL_SURGERY'].includes(
    p.type,
  );
  if (!Array.isArray(p.teeth) || p.teeth.some((x) => !isFdi(x))) out.push('Teeth must be valid tooth numbers');
  else if (needsTeeth && p.teeth.length === 0) out.push('Choose the tooth or teeth');
  if (p.surfaces !== undefined && !(Array.isArray(p.surfaces) && p.surfaces.every((s) => SURFACES.includes(s))))
    out.push('Surfaces are not valid');
  if (p.type === 'RESTORATION' && !p.surfaces?.length) out.push('A restoration needs its surfaces');
  if (typeof p.consentReference !== 'string' || !p.consentReference.trim()) out.push('Record the consent reference');
  if (typeof p.operator !== 'string' || !p.operator.trim()) out.push('Record the operator');
  if (p.la) {
    const la = p.la;
    if (!AGENT_IDS.includes(la.agentId)) out.push('Choose the local anaesthetic from the list');
    if (!(Number.isInteger(la.cartridges) && la.cartridges >= 1 && la.cartridges <= 20))
      out.push('Number of cartridges is 1–20');
    if (!(typeof la.cartridgeVolumeMl === 'number' && la.cartridgeVolumeMl >= 0.5 && la.cartridgeVolumeMl <= 5))
      out.push('Cartridge volume is 0.5–5 mL (as printed on the cartridge)');
    if (!LA_TECHNIQUES.includes(la.technique)) out.push('Choose the injection technique');
    if (la.adrenalineRatio !== undefined && !/^1\s*:\s*[\d,]{3,9}$/.test(la.adrenalineRatio))
      out.push('Adrenaline ratio is written like 1:100,000');
  }
  const d = p.detail ?? {};
  for (const f of fields) {
    const v = d[f.id];
    const empty = v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);
    if (empty) {
      if (f.required) out.push(`${f.label} is required`);
      continue;
    }
    if (f.kind === 'enum' && !(f.values ?? []).includes(v as string)) out.push(`${f.label} is not one of the choices`);
    if (f.kind === 'multi' && !(Array.isArray(v) && v.every((x) => (f.values ?? []).includes(x as string))))
      out.push(`${f.label} are not among the choices`);
    if (f.kind === 'text' && !(typeof v === 'string' && v.length <= 300))
      out.push(`${f.label} is limited to 300 characters`);
    if (f.kind === 'number' && !(typeof v === 'number' && v >= (f.min ?? 0) && v <= (f.max ?? Infinity)))
      out.push(`${f.label} must be ${f.min}–${f.max}${f.unit ? ` ${f.unit}` : ''}`);
    if (f.kind === 'boolean' && typeof v !== 'boolean') out.push(`${f.label} is yes or no`);
    if (f.kind === 'teeth' && !(Array.isArray(v) && v.length > 0 && v.every((x) => isFdi(x as number))))
      out.push(`${f.label} must be tooth numbers`);
  }
  for (const k of Object.keys(d))
    if (!fields.some((f) => f.id === k)) out.push(`${k} does not belong to ${PROCEDURE_LABELS[p.type].toLowerCase()}`);
  if (p.notes !== undefined && !(typeof p.notes === 'string' && p.notes.length <= 1000))
    out.push('Notes are limited to 1000 characters');
  return out;
}

export interface LaVisitCheck {
  status: LaStatus;
  /** Per agent: total mg against its maximum for this patient. */
  agents: Array<{ agentId: LaAgentId; label: string; totalMg: number; maxMg: number; percentOfMax: number }>;
  /** Sum of each agent's share of its maximum (100 % = the limit). */
  combinedPercent: number;
  pendingClinicalReview: boolean;
  message: string;
}

/** The visit's local anaesthetic across procedures, for a weight in kg (always weight-based). */
export function laVisitCheck(records: readonly LaRecord[], weightKg: number): LaVisitCheck | { error: string } {
  const byAgent = new Map<LaAgentId, number[]>();
  for (const r of records)
    byAgent.set(r.agentId, [
      ...(byAgent.get(r.agentId) ?? []),
      ...Array.from({ length: r.cartridges }, () => r.cartridgeVolumeMl),
    ]);
  const agents: LaVisitCheck['agents'] = [];
  let pending = false;
  for (const [agentId, volumes] of byAgent) {
    const res = laCheck({ agentId, cartridgeVolumesMl: volumes, weightKg });
    if (!res.ok) return { error: res.reason };
    pending ||= res.value.pendingClinicalReview;
    agents.push({
      agentId,
      label: LA_LIMITS.agents.find((a) => a.id === agentId)?.label ?? agentId,
      totalMg: Math.round(res.value.totalMg * 10) / 10,
      maxMg: Math.round(res.value.maxMg * 10) / 10,
      percentOfMax: Math.round(res.value.percentOfMax * 10) / 10,
    });
  }
  const combined = Math.round(agents.reduce((s, a) => s + a.percentOfMax, 0) * 10) / 10;
  const status: LaStatus = combined > 100 ? 'hard_stop' : combined >= 80 ? 'warning' : 'ok';
  const words = agents.map((a) => `${a.label} ${a.totalMg} mg of ${a.maxMg} mg`).join('; ');
  return {
    status,
    agents,
    combinedPercent: combined,
    pendingClinicalReview: pending,
    message:
      status === 'hard_stop'
        ? `Local anaesthetic above the maximum for ${weightKg} kg (${combined} %): ${words}`
        : status === 'warning'
          ? `Local anaesthetic at ${combined} % of the maximum for ${weightKg} kg: ${words}`
          : `Local anaesthetic ${combined} % of the maximum for ${weightKg} kg: ${words}`,
  };
}

export const procedureText = (p: Pick<ProcedureRecord, 'type' | 'teeth' | 'surfaces'>, toothName = String): string =>
  `${PROCEDURE_LABELS[p.type]}${p.teeth.length ? ` ${p.teeth.map(toothName).join(', ')}` : ''}${
    p.surfaces?.length ? ` (${p.surfaces.join(', ')})` : ''
  }`;
