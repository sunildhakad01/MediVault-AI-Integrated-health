import { CLASSES, CURATED_PAIRS, type Matcher } from './curated.ts';

// Prescription safety gates (brief §7.0.9), in order: allergy → interaction → duplicate →
// dose & organ → population. Pure: the API gathers the facts, runs the gates, persists
// override reasons. Without licensed drug data the gates match normalised ingredient names
// and say so; they never claim a combination is safe.

export type Gate = 'ALLERGY' | 'INTERACTION' | 'DUPLICATE' | 'DOSE' | 'POPULATION';
/**
 * blocked   — cannot be overridden (e.g. allergies not assessed, weight missing for a mg/kg dose)
 * hard_stop — override needs a reason (≥ 15 characters) and step-up
 * major     — interrupts; override needs a reason (≥ 15 characters)
 * moderate  — shown inline; no reason needed
 * minor     — available on request
 */
export type Severity = 'blocked' | 'hard_stop' | 'major' | 'moderate' | 'minor';

export interface RxItem {
  position: number;
  drugText: string;
  dose?: number | null;
  doseUnit?: string | null;
  timesPerDay?: number | null;
  intervalHours?: number | null;
}

export interface Allergy {
  id: string;
  substanceText: string;
  /** VERIFIED = recorded by a clinician; PATIENT_REPORTED = from the patient's own profile. */
  source: 'VERIFIED' | 'PATIENT_REPORTED';
}

export interface CurrentMed {
  drugText: string;
  source: 'PLATFORM' | 'EXTERNAL' | 'PATIENT_REPORTED';
}

export interface RxFacts {
  allergyStatus: 'NO_KNOWN_ALLERGIES' | 'KNOWN_ALLERGIES' | 'NOT_YET_ASSESSED';
  allergies: readonly Allergy[];
  currentMeds: readonly CurrentMed[];
  ageYears: number | null;
  /** Weight recorded within its staleness window, else null. */
  weightKg: number | null;
  egfr: number | null;
  pregnant: boolean | null;
  lactating: boolean | null;
  /** Dermatology encounters: what isotretinoin needs recorded before it can be issued (§7.2). */
  isotretinoin?: {
    reproductivePotential: 'YES' | 'NO' | 'NOT_APPLICABLE' | null;
    pregnancyStatus: 'NOT_PREGNANT' | 'PREGNANT' | 'UNKNOWN' | null;
    baselineLabsConfirmed: boolean;
  };
}

export interface Finding {
  /** Stable for the same problem across re-checks: overrides are matched on it. */
  id: string;
  gate: Gate;
  rule: string;
  severity: Severity;
  message: string;
  positions: number[];
}

export const OVERRIDE_REASON_MIN = 15;

export const needsReason = (f: Finding) => f.severity === 'hard_stop' || f.severity === 'major';
export const needsStepUp = (f: Finding) => f.severity === 'hard_stop';

/** Lower-case words of a drug or substance name (letters and digits only). */
export function words(text: string): string[] {
  return text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
}

/** Whole-word (or whole-phrase) occurrence of `name` in `text`. */
export function mentions(text: string, name: string): boolean {
  const t = ` ${words(text).join(' ')} `;
  const n = words(name).join(' ');
  return n.length > 0 && t.includes(` ${n} `);
}

/** Ingredient names recognised in a drug text (direct, or as a class member). */
export function ingredientsOf(text: string): string[] {
  const found = new Set<string>();
  for (const c of Object.values(CLASSES)) for (const m of c.members) if (mentions(text, m)) found.add(m);
  for (const p of CURATED_PAIRS)
    for (const side of [p.a, p.b])
      if ('ingredient' in side && mentions(text, side.ingredient)) found.add(side.ingredient);
  return [...found];
}

const matches = (text: string, m: Matcher): boolean =>
  'ingredient' in m ? mentions(text, m.ingredient) : CLASSES[m.class]?.members.some((x) => mentions(text, x)) === true;

const classesOf = (text: string) => Object.values(CLASSES).filter((c) => c.members.some((m) => mentions(text, m)));

// ── 1. allergy & intolerance ─────────────────────────────────────────────────

function allergyGate(items: readonly RxItem[], f: RxFacts): Finding[] {
  if (f.allergyStatus === 'NOT_YET_ASSESSED')
    return [
      {
        id: 'ALLERGY|not-assessed',
        gate: 'ALLERGY',
        rule: 'allergy.not-assessed',
        severity: 'blocked',
        message: 'Allergies have not been assessed for this patient — review them before prescribing',
        positions: items.map((i) => i.position),
      },
    ];
  const out: Finding[] = [];
  for (const it of items) {
    for (const a of f.allergies) {
      const substance = a.substanceText.trim();
      const tag = a.source === 'PATIENT_REPORTED' ? ' (patient-reported)' : '';
      // The substance itself, or the drug named in the substance (e.g. "amoxicillin rash").
      const direct =
        mentions(it.drugText, substance) || words(substance).some((w) => w.length >= 4 && mentions(it.drugText, w));
      const cls = Object.values(CLASSES).find(
        (c) => c.aliases.some((x) => mentions(substance, x)) && c.members.some((m) => mentions(it.drugText, m)),
      );
      if (!direct && !cls) continue;
      out.push({
        id: `ALLERGY|${a.id}|${it.position}`,
        gate: 'ALLERGY',
        rule: cls && !direct ? `allergy.class.${cls.id}` : 'allergy.substance',
        severity: 'hard_stop',
        message:
          cls && !direct
            ? `${it.drugText} is in ${cls.label}; allergy recorded to ${substance}${tag}`
            : `${it.drugText} matches the recorded allergy to ${substance}${tag}`,
        positions: [it.position],
      });
    }
  }
  return out;
}

// ── 2. interaction ───────────────────────────────────────────────────────────

export interface InteractionProvider {
  readonly name: string;
  check(items: readonly RxItem[], current: readonly CurrentMed[]): Finding[];
}

export const curatedHighSeverity: InteractionProvider = {
  name: 'CuratedHighSeverityProvider',
  check(items, current) {
    const out: Finding[] = [];
    type Entry = { text: string; position: number | null; source: string };
    const pool: Entry[] = [
      ...items.map((i) => ({ text: i.drugText, position: i.position, source: 'this prescription' })),
      ...current.map((m) => ({
        text: m.drugText,
        position: null,
        source: m.source === 'PATIENT_REPORTED' ? 'patient-reported medicine' : 'current medicine',
      })),
    ];
    for (const p of CURATED_PAIRS) {
      for (const x of pool) {
        if (!matches(x.text, p.a)) continue;
        for (const y of pool) {
          if (x === y || !matches(y.text, p.b)) continue;
          // At least one side is being prescribed now.
          if (x.position === null && y.position === null) continue;
          const positions = [x.position, y.position].filter((n): n is number => n !== null).sort((a, b) => a - b);
          const other = x.position === null ? x : y.position === null ? y : null;
          out.push({
            id: `INTERACTION|${p.id}|${positions.join(',')}|${other ? words(other.text).join('-') : ''}`,
            gate: 'INTERACTION',
            rule: `interaction.${p.id}`,
            severity: p.severity,
            message: `${p.message} (${x.text} + ${y.text}${other ? `, ${other.source}` : ''})`,
            positions,
          });
        }
      }
    }
    return out;
  },
};

// ── 3. duplicate therapy ─────────────────────────────────────────────────────

function duplicateGate(items: readonly RxItem[], current: readonly CurrentMed[]): Finding[] {
  const out: Finding[] = [];
  const seen = new Set<string>();
  const add = (f: Finding) => {
    if (!seen.has(f.id)) out.push(f);
    seen.add(f.id);
  };
  const same = (a: string, b: string) => {
    const ia = ingredientsOf(a);
    return ia.length ? ia.some((x) => mentions(b, x)) : words(a).join(' ') === words(b).join(' ');
  };
  for (const [i, it] of items.entries()) {
    for (const other of items.slice(i + 1)) {
      if (same(it.drugText, other.drugText))
        add({
          id: `DUPLICATE|same|${it.position},${other.position}`,
          gate: 'DUPLICATE',
          rule: 'duplicate.ingredient',
          severity: 'major',
          message: `${it.drugText} and ${other.drugText} contain the same medicine`,
          positions: [it.position, other.position],
        });
      else {
        const shared = classesOf(it.drugText).find(
          (c) => classesOf(other.drugText).some((d) => d.id === c.id) && c.id !== 'serotonergic',
        );
        if (shared)
          add({
            id: `DUPLICATE|class.${shared.id}|${it.position},${other.position}`,
            gate: 'DUPLICATE',
            rule: `duplicate.class.${shared.id}`,
            severity: 'major',
            message: `${it.drugText} and ${other.drugText} are both ${shared.label}`,
            positions: [it.position, other.position],
          });
      }
    }
    for (const m of current) {
      if (!same(it.drugText, m.drugText)) continue;
      const reported = m.source === 'PATIENT_REPORTED';
      add({
        id: `DUPLICATE|current|${it.position}|${words(m.drugText).join('-')}`,
        gate: 'DUPLICATE',
        rule: reported ? 'duplicate.patient-reported' : 'duplicate.current',
        severity: reported ? 'moderate' : 'major',
        message: `${it.drugText} duplicates ${reported ? 'a medicine the patient reports taking' : 'a current medicine'}: ${m.drugText}`,
        positions: [it.position],
      });
    }
  }
  return out;
}

// ── 4. dose & organ adjustment ───────────────────────────────────────────────

function doseGate(items: readonly RxItem[], f: RxFacts): Finding[] {
  const out: Finding[] = [];
  for (const it of items) {
    if (it.doseUnit && /\/kg$/i.test(it.doseUnit.trim()) && f.weightKg === null)
      out.push({
        id: `DOSE|weight|${it.position}`,
        gate: 'DOSE',
        rule: 'dose.weight-required',
        severity: 'blocked',
        message: `${it.drugText} is dosed per kg — record a current weight first`,
        positions: [it.position],
      });
    if (it.timesPerDay && it.intervalHours && it.timesPerDay * it.intervalHours > 24)
      out.push({
        id: `DOSE|frequency|${it.position}`,
        gate: 'DOSE',
        rule: 'dose.frequency-inconsistent',
        severity: 'blocked',
        message: `${it.drugText}: ${it.timesPerDay} times a day every ${it.intervalHours} h does not fit in a day`,
        positions: [it.position],
      });
  }
  if (f.egfr !== null && f.egfr < 30)
    out.push({
      id: 'DOSE|renal',
      gate: 'DOSE',
      rule: 'dose.renal-egfr-below-30',
      severity: 'moderate',
      message: `eGFR ${Math.round(f.egfr)} mL/min/1.73m² — review renally cleared medicines and doses`,
      positions: items.map((i) => i.position),
    });
  if (items.length)
    out.push({
      id: 'DOSE|reference',
      gate: 'DOSE',
      rule: 'dose.reference-unavailable',
      severity: 'minor',
      message: 'Dose-range reference data is not connected — check doses against your reference',
      positions: [],
    });
  return out;
}

// ── 5. population flags ──────────────────────────────────────────────────────

function populationGate(items: readonly RxItem[], f: RxFacts): Finding[] {
  const all = items.map((i) => i.position);
  const out: Finding[] = [];
  if (!items.length) return out;
  if (f.pregnant)
    out.push({
      id: 'POPULATION|pregnancy',
      gate: 'POPULATION',
      rule: 'population.pregnancy',
      severity: 'moderate',
      message: 'Patient is recorded as pregnant — check each medicine for use in pregnancy',
      positions: all,
    });
  if (f.lactating)
    out.push({
      id: 'POPULATION|lactation',
      gate: 'POPULATION',
      rule: 'population.lactation',
      severity: 'moderate',
      message: 'Patient is recorded as breastfeeding — check each medicine for use in lactation',
      positions: all,
    });
  // Isotretinoin (§7.2 Dermatology Rx): weight, pregnancy status when of reproductive potential,
  // and reviewed baseline tests are required; a recorded pregnancy blocks it. Not overridable.
  const iso = items.filter((i) => mentions(i.drugText, 'isotretinoin')).map((i) => i.position);
  if (iso.length) {
    const t = f.isotretinoin;
    const missing: string[] = [];
    if (f.weightKg === null) missing.push('a current weight');
    if (!t?.reproductivePotential) missing.push('whether the patient is of reproductive potential');
    else if (
      t.reproductivePotential === 'YES' &&
      t.pregnancyStatus !== 'NOT_PREGNANT' &&
      t.pregnancyStatus !== 'PREGNANT'
    )
      missing.push('the pregnancy status');
    if (!t?.baselineLabsConfirmed) missing.push('confirmation that the baseline tests were reviewed');
    if (t?.reproductivePotential === 'YES' && t.pregnancyStatus === 'PREGNANT')
      out.push({
        id: 'POPULATION|isotretinoin-pregnancy',
        gate: 'POPULATION',
        rule: 'population.isotretinoin-pregnancy',
        severity: 'blocked',
        message: 'Isotretinoin cannot be prescribed: the patient is recorded as pregnant',
        positions: iso,
      });
    else if (missing.length)
      out.push({
        id: 'POPULATION|isotretinoin-requirements',
        gate: 'POPULATION',
        rule: 'population.isotretinoin-requirements',
        severity: 'blocked',
        message: `Isotretinoin needs ${missing.join(', ')} recorded in this encounter`,
        positions: iso,
      });
  }
  if (f.ageYears !== null && f.ageYears >= 65)
    out.push({
      id: 'POPULATION|older-adult',
      gate: 'POPULATION',
      rule: 'population.age-65',
      severity: 'minor',
      message: 'Patient is 65 or older — review against the Beers criteria (list not connected)',
      positions: all,
    });
  return out;
}

export interface GateReport {
  findings: Finding[];
  /** Interaction screening is limited to the curated provider's pairs. */
  interactionCoverage: 'LIMITED';
}

export function runGates(
  items: readonly RxItem[],
  facts: RxFacts,
  provider: InteractionProvider = curatedHighSeverity,
): GateReport {
  return {
    findings: [
      ...allergyGate(items, facts),
      ...provider.check(items, facts.currentMeds),
      ...duplicateGate(items, facts.currentMeds),
      ...doseGate(items, facts),
      ...populationGate(items, facts),
    ],
    interactionCoverage: 'LIMITED',
  };
}

export interface OverrideCheck {
  /** Findings that cannot proceed at all. */
  blocked: Finding[];
  /** Findings that still need a reason (≥ 15 characters). */
  missing: Finding[];
  /** Whether step-up re-authentication is needed (a hard stop is being overridden). */
  stepUp: boolean;
}

/** Which findings stop issue, given the override reasons supplied (by finding id). */
export function checkOverrides(findings: readonly Finding[], reasons: Readonly<Record<string, string>>): OverrideCheck {
  const blocked = findings.filter((f) => f.severity === 'blocked');
  const missing = findings.filter((f) => needsReason(f) && (reasons[f.id] ?? '').trim().length < OVERRIDE_REASON_MIN);
  return { blocked, missing, stepUp: findings.some(needsStepUp) };
}
