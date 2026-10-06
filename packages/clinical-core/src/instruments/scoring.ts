import { fail, invalid, invalidItems, ok, sum, type CalcResult } from '../calc/core.ts';
import { auditScore, dass21, epds, gad7, k10, pcl5, phq9 } from '../calc/psychology.ts';

// Scoring of an administration (brief §7.0.13 "raw → derived scores … severity band"): the
// §8.2 scorers, keyed by registry id. Responses are numbers by item position (or DASS-21
// subscale sums); no item wording is involved. The risk items (PHQ-9 item 9, EPDS item 10)
// drive the deterministic risk workflow (§7.4) — never AI.

export type AdministrationInput =
  { mode: 'ITEMS'; items: number[] } | { mode: 'SUBSCALES'; subscales: Record<string, number> };

export interface ScoreResult {
  raw: number;
  /** e.g. DASS-21 subscale scores (×2). */
  derived: Record<string, number>;
  /** Severity band / level / zone as in §8.2, or null when the brief gives none. */
  band: string | null;
  /** Bands per subscale (DASS-21). */
  subscaleBands?: Record<string, string>;
  riskEscalation: boolean;
}

export interface Scorer {
  mode: AdministrationInput['mode'];
  itemCount?: number;
  itemMin?: number;
  itemMax?: number;
  subscales?: readonly string[];
  /** 1-based item whose positive answer escalates risk. */
  riskItem?: number;
  score(input: AdministrationInput): CalcResult<ScoreResult>;
}

const itemsOf = (input: AdministrationInput): number[] | null => (input.mode === 'ITEMS' ? input.items : null);
const plainSum =
  (count: number, min: number, max: number) =>
  (input: AdministrationInput): CalcResult<ScoreResult> => {
    const items = itemsOf(input);
    const bad = invalidItems(items, count, min, max);
    if (bad) return fail(bad);
    return ok({ raw: sum(items as number[]), derived: {}, band: null, riskEscalation: false });
  };
const needItems = () => fail('enter a response for every item');

export const SCORERS: Readonly<Record<string, Scorer>> = {
  phq9: {
    mode: 'ITEMS',
    itemCount: 9,
    itemMin: 0,
    itemMax: 3,
    riskItem: 9,
    score: (input) => {
      const items = itemsOf(input);
      if (!items) return needItems();
      const r = phq9(items);
      return r.ok
        ? ok({ raw: r.value.score, derived: {}, band: r.value.severity, riskEscalation: r.value.riskEscalation })
        : r;
    },
  },
  gad7: {
    mode: 'ITEMS',
    itemCount: 7,
    itemMin: 0,
    itemMax: 3,
    score: (input) => {
      const items = itemsOf(input);
      if (!items) return needItems();
      const r = gad7(items);
      return r.ok ? ok({ raw: r.value.score, derived: {}, band: r.value.severity, riskEscalation: false }) : r;
    },
  },
  k10: {
    mode: 'ITEMS',
    itemCount: 10,
    itemMin: 1,
    itemMax: 5,
    score: (input) => {
      const items = itemsOf(input);
      if (!items) return needItems();
      const r = k10(items);
      return r.ok ? ok({ raw: r.value.score, derived: {}, band: r.value.level, riskEscalation: false }) : r;
    },
  },
  pcl5: {
    mode: 'ITEMS',
    itemCount: 20,
    itemMin: 0,
    itemMax: 4,
    score: (input) => {
      const items = itemsOf(input);
      if (!items) return needItems();
      const r = pcl5(items);
      return r.ok
        ? ok({
            raw: r.value.score,
            derived: {},
            band: r.value.provisionalPositive ? 'provisional_positive' : 'below_cut_off',
            riskEscalation: false,
          })
        : r;
    },
  },
  audit: {
    mode: 'ITEMS',
    itemCount: 10,
    itemMin: 0,
    itemMax: 4,
    score: (input) => {
      const items = itemsOf(input);
      if (!items) return needItems();
      const r = auditScore(items);
      return r.ok ? ok({ raw: r.value.score, derived: {}, band: r.value.zone, riskEscalation: false }) : r;
    },
  },
  epds: {
    mode: 'ITEMS',
    itemCount: 10,
    itemMin: 0,
    itemMax: 3,
    riskItem: 10,
    score: (input) => {
      const items = itemsOf(input);
      if (!items) return needItems();
      const r = epds(items);
      return r.ok
        ? ok({
            raw: r.value.score,
            derived: {},
            band: r.value.probableDepression ? 'probable_depression' : 'below_cut_off',
            riskEscalation: r.value.riskEscalation,
          })
        : r;
    },
  },
  dass21: {
    mode: 'SUBSCALES',
    subscales: ['depression', 'anxiety', 'stress'],
    score: (input) => {
      if (input.mode !== 'SUBSCALES') return fail('enter the depression, anxiety and stress sums');
      const s = input.subscales;
      const bad = invalid({
        depression: [s.depression, 0, 21],
        anxiety: [s.anxiety, 0, 21],
        stress: [s.stress, 0, 21],
      });
      if (bad) return fail(bad);
      const extra = Object.keys(s).find((k) => !['depression', 'anxiety', 'stress'].includes(k));
      if (extra) return fail(`unknown subscale ${extra}`);
      const r = dass21({
        depression: s.depression as number,
        anxiety: s.anxiety as number,
        stress: s.stress as number,
      });
      if (!r.ok) return r;
      const v = r.value;
      return ok({
        raw: (s.depression as number) + (s.anxiety as number) + (s.stress as number),
        derived: { depression: v.depression.score, anxiety: v.anxiety.score, stress: v.stress.score },
        band: null,
        subscaleBands: { depression: v.depression.band, anxiety: v.anxiety.band, stress: v.stress.band },
        riskEscalation: false,
      });
    },
  },
  // Enabled screeners without bands in the brief: totals only, no interpretation configured.
  phq2: { mode: 'ITEMS', itemCount: 2, itemMin: 0, itemMax: 3, score: plainSum(2, 0, 3) },
  gad2: { mode: 'ITEMS', itemCount: 2, itemMin: 0, itemMax: 3, score: plainSum(2, 0, 3) },
  auditc: { mode: 'ITEMS', itemCount: 3, itemMin: 0, itemMax: 4, score: plainSum(3, 0, 4) },
};

/** Scores an administration of a registry instrument, or says why it cannot be scored here. */
export function scoreInstrument(id: string, input: AdministrationInput): CalcResult<ScoreResult> {
  const s = SCORERS[id];
  if (!s) return fail('this instrument has no scoring in MediVault — record it as an external result');
  if (s.mode !== input.mode)
    return fail(s.mode === 'ITEMS' ? 'enter a response for every item' : 'enter the subscale sums');
  return s.score(input);
}

/** Plain words for a band code, e.g. "moderately_severe" → "Moderately severe". */
export const bandLabel = (band: string | null) =>
  band ? band.charAt(0).toUpperCase() + band.slice(1).replace(/_/g, ' ') : 'No interpretation configured';
