import {
  RED_FLAG_LABELS,
  RESTRICTED_WEIGHT_BEARING,
  type ExerciseRegion,
  type LoadTag,
  type Precaution,
  type RedFlag,
  type RedFlagDecision,
} from './constants.ts';
import type { PlanExercise, RehabPlanContent } from './plan.ts';

// Rehabilitation plan safety (brief §7.5): recorded precautions propagate to every session
// and are checked against what each exercise loads; a positive red flag escalates and blocks
// publishing until the clinician records a decision. Conflicts are not silently allowed — an
// exercise that conflicts with an active precaution needs a stated reason to stay in the plan.
// The precaution → load table is a conservative starting point pending clinical review.

export interface PrecautionRecord {
  type: Exclude<Precaution, 'NONE'>;
  weightBearing?: string;
  weightBearingPct?: number;
  side?: string;
  region?: string;
  details?: string;
  /** YYYY-MM-DD; the precaution lapses after this day. */
  until?: string;
}

export interface RedFlagState {
  positive: RedFlag[];
  decision: RedFlagDecision | null;
  rationale?: string | null;
}

export interface RehabFinding {
  code: 'RED_FLAG_UNRESOLVED' | 'RED_FLAG_HOLD' | 'PRECAUTION_CONFLICT';
  /** BLOCK stops publication; a conflict with a recorded reason is kept as WARN. */
  severity: 'BLOCK' | 'WARN';
  message: string;
  exerciseIndex?: number;
  precaution?: PrecautionRecord['type'];
}

export const PRECAUTION_LABELS: Record<PrecautionRecord['type'], string> = {
  WEIGHT_BEARING: 'Weight-bearing restriction',
  ROM_RESTRICTION: 'Range-of-motion restriction',
  SPINAL: 'Spinal precautions',
  STERNAL: 'Sternal precautions',
  FRACTURE_RISK_OSTEOPOROSIS: 'Fracture risk / osteoporosis',
  BONE_METASTASES: 'Bone metastases',
  DVT_RISK: 'DVT risk',
  DVT_ACTIVE: 'Active DVT',
  RECENT_GRAFT: 'Recent graft',
};

/** Banner text for a precaution, e.g. "Weight-bearing restriction: PWB 50 % (left knee) until 2026-11-01". */
export function precautionText(p: PrecautionRecord): string {
  const bits: string[] = [];
  if (p.weightBearing)
    bits.push(p.weightBearing === 'PWB' && p.weightBearingPct ? `PWB ${p.weightBearingPct} %` : p.weightBearing);
  const where = [p.side?.toLowerCase(), p.region?.replace(/_/g, ' ')].filter(Boolean).join(' ');
  if (where) bits.push(`(${where})`);
  if (p.details) bits.push(`— ${p.details}`);
  if (p.until) bits.push(`until ${p.until}`);
  return `${PRECAUTION_LABELS[p.type]}${bits.length ? `: ${bits.join(' ')}` : ''}`;
}

/** Precautions still in force on `today` (YYYY-MM-DD). */
export const activePrecautions = (list: readonly PrecautionRecord[], today: string) =>
  list.filter((p) => !p.until || p.until >= today);

const REGION_SCOPE: Record<string, readonly ExerciseRegion[]> = {
  cervical: ['cervical'],
  thoracic: ['thoracic'],
  lumbar: ['lumbar', 'core'],
  shoulder: ['shoulder'],
  elbow: ['elbow'],
  wrist_hand: ['wrist_hand'],
  hip: ['hip'],
  knee: ['knee'],
  ankle_foot: ['ankle_foot'],
  chest: ['thoracic', 'shoulder'],
  upper_limb: ['shoulder', 'elbow', 'wrist_hand'],
  lower_limb: ['hip', 'knee', 'ankle_foot'],
};
const inScope = (p: PrecautionRecord, e: PlanExercise) =>
  !p.region || !REGION_SCOPE[p.region] || (REGION_SCOPE[p.region] as readonly string[]).includes(e.region);
const loads = (e: PlanExercise, tags: readonly LoadTag[]) => e.tags.some((t) => tags.includes(t));

/** Why `e` conflicts with `p`, or null. */
export function conflict(p: PrecautionRecord, e: PlanExercise): string | null {
  switch (p.type) {
    case 'WEIGHT_BEARING':
      return (RESTRICTED_WEIGHT_BEARING as readonly string[]).includes(p.weightBearing ?? '') &&
        loads(e, ['LOWER_LIMB_WEIGHT_BEARING', 'HIGH_IMPACT'])
        ? `loads the lower limb while weight-bearing is ${p.weightBearing}`
        : null;
    case 'SPINAL':
      return loads(e, ['SPINAL_FLEXION', 'SPINAL_ROTATION', 'LIFTING'])
        ? 'loads spinal flexion, rotation or lifting'
        : null;
    case 'STERNAL':
      return loads(e, ['UPPER_LIMB_LOAD', 'OVERHEAD', 'LIFTING'])
        ? 'loads the upper limbs (sternal precautions)'
        : null;
    case 'FRACTURE_RISK_OSTEOPOROSIS':
      return loads(e, ['SPINAL_FLEXION', 'SPINAL_ROTATION', 'HIGH_IMPACT'])
        ? 'includes spinal flexion, rotation or impact'
        : null;
    case 'BONE_METASTASES':
      return loads(e, ['HIGH_IMPACT', 'RESISTANCE', 'LIFTING', 'SPINAL_ROTATION'])
        ? 'includes impact, resistance, lifting or rotation'
        : null;
    case 'DVT_ACTIVE':
      return 'active DVT: review every exercise before prescribing';
    case 'ROM_RESTRICTION':
      return inScope(p, e) && (e.category === 'ROM' || e.category === 'STRETCHING' || loads(e, ['END_RANGE_STRETCH']))
        ? 'moves into the restricted range'
        : null;
    case 'RECENT_GRAFT':
      return inScope(p, e) && loads(e, ['END_RANGE_STRETCH', 'RESISTANCE'])
        ? 'stretches or loads the grafted area'
        : null;
    case 'DVT_RISK':
      return null;
  }
}

/** Every safety finding for publishing `plan` under the recorded precautions and red flags. */
export function checkRehabPlan(
  plan: RehabPlanContent,
  ctx: { precautions: readonly PrecautionRecord[]; redFlags: RedFlagState; today: string },
): RehabFinding[] {
  const out: RehabFinding[] = [];
  const { positive, decision, rationale } = ctx.redFlags;
  if (positive.length) {
    const names = positive.map((f) => RED_FLAG_LABELS[f]).join('; ');
    if (!decision)
      out.push({
        code: 'RED_FLAG_UNRESOLVED',
        severity: 'BLOCK',
        message: `Red flag: ${names}. Record your decision (referral or clearance) before publishing.`,
      });
    else if (decision === 'REFERRED_HOLD_TREATMENT')
      out.push({
        code: 'RED_FLAG_HOLD',
        severity: 'BLOCK',
        message: `Red flag: ${names}. Treatment is on hold pending referral.`,
      });
    else if (!rationale || rationale.trim().length < 10)
      out.push({
        code: 'RED_FLAG_UNRESOLVED',
        severity: 'BLOCK',
        message: `Red flag: ${names}. Write the rationale for continuing (at least 10 characters).`,
      });
  }
  for (const p of activePrecautions(ctx.precautions, ctx.today))
    for (const [i, e] of plan.exercises.entries()) {
      const why = conflict(p, e);
      if (!why) continue;
      const reasoned = !!e.conflictReason && e.conflictReason.trim().length >= 10;
      out.push({
        code: 'PRECAUTION_CONFLICT',
        severity: reasoned ? 'WARN' : 'BLOCK',
        message: `${e.name} ${why} (${PRECAUTION_LABELS[p.type]})${reasoned ? ` — kept: ${e.conflictReason}` : '. Remove it or give a reason.'}`,
        exerciseIndex: i,
        precaution: p.type,
      });
    }
  return out;
}

export const blockingRehab = (findings: readonly RehabFinding[]) => findings.filter((f) => f.severity === 'BLOCK');
