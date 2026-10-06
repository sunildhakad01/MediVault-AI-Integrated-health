import type { FieldDefinition, FormDefinition, ValueSpec } from './types.ts';
import { HOUSEHOLD_UNITS, MEAL_SLOTS, type HouseholdUnit, type MealSlot } from '../nutrition/plan.ts';
import { annotationsProblem } from '../diagrams/engine.ts';
import { diagramById } from '../diagrams/index.ts';
import { rowsProblem } from './rows.ts';

// Value validation for the field engine. The UI and the API run the same checks, so a draft
// the screen accepts is a draft the server accepts.

export const DIAGNOSIS_RANKS = ['PRIMARY', 'SECONDARY', 'DIFFERENTIAL'] as const;
export const DIAGNOSIS_CERTAINTY = ['CONFIRMED', 'PROVISIONAL'] as const;

export interface DiagnosisEntry {
  rank: (typeof DIAGNOSIS_RANKS)[number];
  certainty: (typeof DIAGNOSIS_CERTAINTY)[number];
  icd10Code?: string;
  snomedCode?: string;
  display: string;
  freeText?: string;
  uncodedReason?: string;
}

export interface FollowUpEntry {
  dueDate: string;
  purpose: string;
}

/** ICD-10 code shape (A00 … Z99 with an optional subdivision); existence is checked against terminology. */
export function isIcd10Shape(code: string): boolean {
  const [category, sub, ...rest] = code.split('.');
  if (rest.length || !category || !/^[A-Z][0-9]{2}$/.test(category)) return false;
  return sub === undefined || /^[0-9A-Z]{1,4}$/.test(sub);
}
/** SNOMED CT concept id shape (SCTID, 6–18 digits). */
export const SNOMED_SHAPE = /^[0-9]{6,18}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown, min: number, max: number) =>
  typeof v === 'string' && v.trim().length >= min && v.length <= max;
const optText = (v: unknown, max: number) => v === undefined || text(v, 1, max);

const validDate = (v: unknown): v is string => {
  if (typeof v !== 'string' || !DATE.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
};

function diagnosisProblem(v: unknown, i: number): string | null {
  const at = `diagnosis ${i + 1}`;
  if (!isObject(v)) return `${at} is not an entry`;
  const known = new Set(['rank', 'certainty', 'icd10Code', 'snomedCode', 'display', 'freeText', 'uncodedReason']);
  const extra = Object.keys(v).find((k) => !known.has(k));
  if (extra) return `${at}: unknown property ${extra}`;
  if (!DIAGNOSIS_RANKS.includes(v.rank as DiagnosisEntry['rank']))
    return `${at}: rank must be PRIMARY, SECONDARY or DIFFERENTIAL`;
  if (!DIAGNOSIS_CERTAINTY.includes(v.certainty as DiagnosisEntry['certainty']))
    return `${at}: certainty must be CONFIRMED or PROVISIONAL`;
  if (!text(v.display, 1, 300)) return `${at}: a name is required (up to 300 characters)`;
  if (v.icd10Code !== undefined && !(typeof v.icd10Code === 'string' && isIcd10Shape(v.icd10Code)))
    return `${at}: not an ICD-10 code`;
  if (v.snomedCode !== undefined && !(typeof v.snomedCode === 'string' && SNOMED_SHAPE.test(v.snomedCode)))
    return `${at}: not a SNOMED CT concept id`;
  if (!optText(v.freeText, 500)) return `${at}: free text is limited to 500 characters`;
  if (!optText(v.uncodedReason, 300)) return `${at}: the uncoded reason is limited to 300 characters`;
  // Free text is an adjunct to a code; without one, the clinician says why it is uncoded (§7.0.12).
  if (v.icd10Code === undefined && v.snomedCode === undefined && v.uncodedReason === undefined)
    return `${at}: choose a coded diagnosis or say why it is uncoded`;
  return null;
}

export interface RecallEntry {
  time?: string;
  items: Array<{ food: string; quantity?: number; unit?: HouseholdUnit }>;
}
/** Meal slot → what was eaten. */
export type Recall = Partial<Record<MealSlot, RecallEntry>>;

function recallProblem(v: unknown): string | null {
  if (!isObject(v)) return 'must be a recall by meal';
  const slots = Object.keys(v);
  if (!slots.length) return 'record at least one meal';
  for (const slot of slots) {
    if (!MEAL_SLOTS.includes(slot as MealSlot)) return `${slot} is not a meal of the day`;
    const e = v[slot];
    if (!isObject(e) || !Array.isArray(e.items) || e.items.length === 0 || e.items.length > 30)
      return `${slot.toLowerCase()}: list what was eaten`;
    if (e.time !== undefined && !(typeof e.time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(e.time)))
      return `${slot.toLowerCase()}: time must be HH:MM`;
    for (const it of e.items as unknown[]) {
      if (!isObject(it) || !text(it.food, 1, 200)) return `${slot.toLowerCase()}: name each food`;
      if (it.quantity !== undefined && !(typeof it.quantity === 'number' && it.quantity > 0 && it.quantity <= 50))
        return `${slot.toLowerCase()}: quantity must be more than 0 and at most 50`;
      if (it.unit !== undefined && !HOUSEHOLD_UNITS.includes(it.unit as HouseholdUnit))
        return `${slot.toLowerCase()}: choose a household unit`;
    }
  }
  return null;
}

/** Why `v` does not satisfy `spec`, or null when it does. `undefined`/`null` are "no value" and pass. */
export function valueProblem(spec: ValueSpec, v: unknown): string | null {
  if (v === undefined || v === null) return null;
  switch (spec.type) {
    case 'number':
      if (typeof v !== 'number' || !Number.isFinite(v)) return 'must be a number';
      if (spec.integer && !Number.isInteger(v)) return 'must be a whole number';
      return v < spec.min || v > spec.max ? `must be between ${spec.min} and ${spec.max}` : null;
    case 'text':
      return typeof v !== 'string'
        ? 'must be text'
        : v.length > spec.maxLength
          ? `is limited to ${spec.maxLength} characters`
          : null;
    case 'enum':
      return typeof v === 'string' && spec.values.includes(v) ? null : 'is not one of the allowed choices';
    case 'multi':
      return Array.isArray(v) &&
        v.every((x) => typeof x === 'string' && spec.values.includes(x)) &&
        new Set(v).size === v.length
        ? null
        : 'contains a choice that is not allowed';
    case 'boolean':
      return typeof v === 'boolean' ? null : 'must be yes or no';
    case 'tri-state':
      return v === 'YES' || v === 'NO' || v === 'UNKNOWN' ? null : 'must be yes, no or unknown';
    case 'date':
      return validDate(v) ? null : 'must be a date (YYYY-MM-DD)';
    case 'coded':
      return isObject(v) &&
        typeof v.code === 'string' &&
        v.code.length > 0 &&
        v.code.length <= 64 &&
        text(v.display, 1, 500)
        ? null
        : `must be a ${spec.system} concept`;
    case 'diagnosis-list': {
      if (!Array.isArray(v)) return 'must be a list of diagnoses';
      if (v.length > spec.maxItems) return `is limited to ${spec.maxItems} diagnoses`;
      for (const [i, d] of v.entries()) {
        const p = diagnosisProblem(d, i);
        if (p) return p;
      }
      const primaries = v.filter((d) => (d as DiagnosisEntry).rank === 'PRIMARY').length;
      return v.length > 0 && primaries !== 1 ? 'needs exactly one primary diagnosis' : null;
    }
    case 'recall':
      return recallProblem(v);
    case 'rows':
      return rowsProblem(spec, v);
    case 'diagram': {
      const config = diagramById(spec.diagram);
      return config ? annotationsProblem(config, v) : `unknown diagram ${spec.diagram}`;
    }
    case 'follow-up':
      if (!isObject(v) || Object.keys(v).some((k) => k !== 'dueDate' && k !== 'purpose'))
        return 'must have a due date and a purpose';
      if (!validDate(v.dueDate)) return 'due date must be a date (YYYY-MM-DD)';
      return text(v.purpose, 1, 300) ? null : 'purpose is required (up to 300 characters)';
  }
}

export interface DraftCheck {
  /** Only the form's own, editable fields, with values that passed. */
  values: Record<string, unknown>;
  /** Field id → problem. Unknown and computed (read-only) fields are problems too. */
  errors: Record<string, string>;
}

/** Validates a draft (field id → value) against a form definition. */
export function checkDraft(form: FormDefinition, draft: Record<string, unknown>): DraftCheck {
  const byId = new Map<string, FieldDefinition>(form.fields.map((f) => [f.id, f]));
  const out: DraftCheck = { values: {}, errors: {} };
  for (const [id, v] of Object.entries(draft)) {
    const f = byId.get(id);
    if (!f) {
      out.errors[id] = 'is not a field of this form';
      continue;
    }
    if (!f.editable) {
      out.errors[id] = f.computed ? 'is computed and cannot be entered' : 'is read-only';
      continue;
    }
    const p = valueProblem(f.value, v);
    if (p) out.errors[id] = p;
    else if (v !== undefined && v !== null) out.values[id] = v;
  }
  return out;
}
