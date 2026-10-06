// Clinical Psychology / Counselling (brief §7.4): vocabularies from the brief, the
// deterministic risk workflow (never AI), the Clinical Treatment Plan (replaces a
// prescription) and the safety plan (Stanley-Brown structure). Content is what the clinician
// and client write together; nothing clinical is pre-filled except the national crisis line
// the brief names.

export const MODALITIES = [
  'CBT',
  'CBT_I',
  'DBT',
  'ACT',
  'IPT',
  'EMDR',
  'PSYCHODYNAMIC',
  'SCHEMA_THERAPY',
  'MI',
  'ERP',
  'BEHAVIOURAL_ACTIVATION',
  'SYSTEMIC_FAMILY',
  'GROUP',
  'PARENT_MANAGEMENT_TRAINING',
  'OTHER',
] as const;
export type Modality = (typeof MODALITIES)[number];
export const MODALITY_LABELS: Record<Modality, string> = {
  CBT: 'CBT',
  CBT_I: 'CBT-I',
  DBT: 'DBT',
  ACT: 'ACT',
  IPT: 'IPT',
  EMDR: 'EMDR',
  PSYCHODYNAMIC: 'Psychodynamic',
  SCHEMA_THERAPY: 'Schema therapy',
  MI: 'Motivational interviewing',
  ERP: 'ERP',
  BEHAVIOURAL_ACTIVATION: 'Behavioural activation',
  SYSTEMIC_FAMILY: 'Systemic / family',
  GROUP: 'Group',
  PARENT_MANAGEMENT_TRAINING: 'Parent management training',
  OTHER: 'Other',
};
export const DELIVERY = ['IN_PERSON', 'TELE'] as const;
export const STAGES_OF_CHANGE = ['PRECONTEMPLATION', 'CONTEMPLATION', 'PREPARATION', 'ACTION', 'MAINTENANCE'] as const;
export const FORMULATION_MODELS = [
  'CBT_CROSS_SECTIONAL',
  'BECKIAN_LONGITUDINAL',
  'DBT_BIOSOCIAL',
  'SYSTEMIC',
  'OTHER',
] as const;
export const HOMEWORK_COMPLETION = ['NOT_SET', 'NOT_DONE', 'PARTLY_DONE', 'DONE'] as const;

/** Disclosures that start the risk workflow (§7.4). */
export const RISK_DISCLOSURES = ['SUICIDAL_IDEATION', 'SELF_HARM', 'HARM_TO_OTHERS', 'SAFEGUARDING_CONCERN'] as const;
export type RiskDisclosure = (typeof RISK_DISCLOSURES)[number];
export const RISK_DISPOSITIONS = [
  'ROUTINE_FOLLOW_UP',
  'INCREASED_FREQUENCY',
  'CRISIS_REFERRAL',
  'EMERGENCY_SERVICES_CONTACTED',
] as const;
export type RiskDisposition = (typeof RISK_DISPOSITIONS)[number];

/** The crisis line shown on patient-facing session summaries and the safety plan (§7.4). */
export const CRISIS_LINES = [{ name: 'Tele-MANAS', number: '14416' }] as const;

export interface RiskTrigger {
  source: 'PHQ9_ITEM9' | 'EPDS_ITEM10' | 'DISCLOSURE';
  detail: string;
}

/**
 * Deterministic risk triggers for an encounter: an administered instrument whose risk item is
 * positive, or a recorded disclosure. Any trigger makes the risk assessment, a disposition
 * and a safety plan created or reviewed in this encounter required before sign-off.
 */
export function riskTriggers(
  values: Readonly<Record<string, unknown>>,
  administrations: ReadonlyArray<{ instrumentId: string; riskEscalation: boolean }>,
): RiskTrigger[] {
  const out: RiskTrigger[] = [];
  for (const a of administrations)
    if (a.riskEscalation)
      out.push(
        a.instrumentId === 'epds'
          ? { source: 'EPDS_ITEM10', detail: 'EPDS item 10 (thoughts of self-harm) answered above 0' }
          : { source: 'PHQ9_ITEM9', detail: 'PHQ-9 item 9 answered above 0' },
      );
  const disclosed = Array.isArray(values['psych.riskDisclosures']) ? (values['psych.riskDisclosures'] as string[]) : [];
  for (const d of disclosed)
    if ((RISK_DISCLOSURES as readonly string[]).includes(d))
      out.push({ source: 'DISCLOSURE', detail: `Disclosed: ${d.toLowerCase().replace(/_/g, ' ')}` });
  return out;
}

// ── Clinical Treatment Plan ─────────────────────────────────────────────────

export const REFERRAL_TARGETS = ['PSYCHIATRY', 'GP', 'OCCUPATIONAL_THERAPY', 'SOCIAL_WORK', 'OTHER'] as const;

export interface TreatmentPlanContent {
  modality: Modality;
  problems: string[];
  goals: string[];
  /** e.g. "Weekly", "Fortnightly". */
  sessionFrequency: string;
  sessionCount?: number;
  interventions: string;
  homeworkApproach?: string;
  recommendations?: string;
  referrals: Array<{ to: (typeof REFERRAL_TARGETS)[number]; reason: string }>;
  riskPlan?: string;
  reviewDate?: string;
}

const text = (v: unknown, max: number) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const list = (name: string, v: unknown, min: number, max: number, itemMax: number, p: string[]) => {
  if (!Array.isArray(v) || v.length < min) p.push(min ? `Add at least one ${name}` : `${name} must be a list`);
  else if (v.length > max) p.push(`Up to ${max} ${name}s`);
  else
    v.forEach(
      (x, i) =>
        !text(x, itemMax) &&
        p.push(`${name.charAt(0).toUpperCase() + name.slice(1)} ${i + 1}: write it (up to ${itemMax} characters)`),
    );
};

export function treatmentPlanProblems(c: TreatmentPlanContent): string[] {
  const p: string[] = [];
  if (!(MODALITIES as readonly string[]).includes(c.modality)) p.push('Choose the modality');
  list('problem', c.problems, 1, 10, 300, p);
  list('goal', c.goals, 1, 10, 300, p);
  if (!text(c.sessionFrequency, 100)) p.push('Give the session frequency');
  if (
    c.sessionCount !== undefined &&
    !(Number.isInteger(c.sessionCount) && c.sessionCount >= 1 && c.sessionCount <= 200)
  )
    p.push('Planned sessions must be 1–200');
  if (!text(c.interventions, 2000)) p.push('Describe the interventions');
  for (const [k, max] of [
    ['homeworkApproach', 1000],
    ['recommendations', 2000],
    ['riskPlan', 2000],
  ] as const)
    if (c[k] !== undefined && !text(c[k], max)) p.push(`${k} is limited to ${max} characters`);
  if (!Array.isArray(c.referrals) || c.referrals.length > 10) p.push('Up to 10 referrals');
  for (const [i, r] of (c.referrals ?? []).entries())
    if (!(REFERRAL_TARGETS as readonly string[]).includes(r.to) || !text(r.reason, 300))
      p.push(`Referral ${i + 1}: choose where to and give the reason`);
  if (c.reviewDate !== undefined && !DATE.test(c.reviewDate)) p.push('Review date must be YYYY-MM-DD');
  return p;
}

export interface PlanChange {
  path: string;
  kind: 'added' | 'removed' | 'changed';
  before: unknown;
  after: unknown;
}
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const KEYS = [
  'modality',
  'problems',
  'goals',
  'sessionFrequency',
  'sessionCount',
  'interventions',
  'homeworkApproach',
  'recommendations',
  'referrals',
  'riskPlan',
  'reviewDate',
] as const;

/** What changed between two versions, by section (plan and safety plan alike). */
export function diffSections<T extends object>(before: T | null, after: T, keys: readonly (keyof T)[]): PlanChange[] {
  const out: PlanChange[] = [];
  for (const k of keys) {
    const a = before?.[k];
    const b = after[k];
    const empty = (v: unknown) => v === undefined || v === null || (Array.isArray(v) && v.length === 0);
    if (same(empty(a) ? null : a, empty(b) ? null : b)) continue;
    out.push({
      path: String(k),
      kind: empty(a) ? 'added' : empty(b) ? 'removed' : 'changed',
      before: a ?? null,
      after: b ?? null,
    });
  }
  return out;
}
export const diffTreatmentPlans = (a: TreatmentPlanContent | null, b: TreatmentPlanContent) =>
  diffSections(a, b, KEYS as unknown as (keyof TreatmentPlanContent)[]);

// ── Safety plan (Stanley-Brown structure) ────────────────────────────────────

export interface SafetyContact {
  name: string;
  phone?: string;
}
export interface SafetyPlanContent {
  warningSigns: string[];
  copingStrategies: string[];
  /** People and places that help take the mind off things. */
  distractions: string[];
  /** People to ask for help. */
  supportContacts: SafetyContact[];
  /** Professionals or services to contact in a crisis. */
  professionals: SafetyContact[];
  /** Making the environment safe (means safety). */
  meansSafety: string[];
}
export const SAFETY_SECTIONS: ReadonlyArray<[keyof SafetyPlanContent, string]> = [
  ['warningSigns', 'Warning signs'],
  ['copingStrategies', 'Things I can do on my own to cope'],
  ['distractions', 'People and places that help me take my mind off things'],
  ['supportContacts', 'People I can ask for help'],
  ['professionals', 'Professionals and services I can contact in a crisis'],
  ['meansSafety', 'Making my environment safe'],
];
const PHONE = /^\+?[0-9][0-9 -]{2,18}$/;

export function safetyPlanProblems(c: SafetyPlanContent): string[] {
  const p: string[] = [];
  for (const [k, label] of SAFETY_SECTIONS) {
    const v = c[k] as unknown;
    if (!Array.isArray(v)) {
      p.push(`${label}: must be a list`);
      continue;
    }
    if (v.length > 10) p.push(`${label}: up to 10 entries`);
    v.forEach((x: unknown, i: number) => {
      if (k === 'supportContacts' || k === 'professionals') {
        const c2 = x as SafetyContact;
        if (!text(c2?.name, 120)) p.push(`${label} ${i + 1}: give a name`);
        if (c2?.phone !== undefined && !PHONE.test(c2.phone)) p.push(`${label} ${i + 1}: phone number is not valid`);
      } else if (!text(x, 300)) p.push(`${label} ${i + 1}: write it (up to 300 characters)`);
    });
  }
  if (!c.warningSigns?.length) p.push('Add at least one warning sign');
  if (!c.copingStrategies?.length) p.push('Add at least one way to cope');
  if (!c.supportContacts?.length && !c.professionals?.length)
    p.push('Add at least one person or professional to contact');
  return p;
}
export const diffSafetyPlans = (a: SafetyPlanContent | null, b: SafetyPlanContent) =>
  diffSections(
    a,
    b,
    SAFETY_SECTIONS.map(([k]) => k),
  );
