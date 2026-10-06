import type { Rule } from './rules.ts';

// Field registry types (brief §7.0.3). Field definitions are code — typed, reviewed in PRs,
// versioned — and every encounter stores the form definition version it was captured with.

/** M Mandatory · C Conditional (required when `condition` holds) · R Recommended · O Optional */
export type Obligation = 'M' | 'C' | 'R' | 'O';

export type Provenance =
  'P1_INHERITED' | 'P2_COMPUTED' | 'P3_DEVICE' | 'P4_PATIENT_REPORTED' | 'P5_SELECTED' | 'P6_AUTHORED';

export type Workspace = 'NUTRITION' | 'DERMATOLOGY' | 'DENTISTRY' | 'PSYCHOLOGY' | 'PHYSIOTHERAPY' | 'GENERAL';

export type ControlType =
  | 'toggle'
  | 'segmented'
  | 'chips'
  | 'coded-search'
  | 'number-unit'
  | 'duration'
  | 'nrs'
  | 'tri-state'
  | 'body-map-pin'
  | 'tooth-surface'
  | 'grid'
  | 'date'
  | 'free-text';

export type Storage =
  | { kind: 'observation'; code: string }
  | { kind: 'column'; table: string; column: string }
  | { kind: 'json'; table: string; path: string; schemaVersion: number };

/** Value validation is expressed as data here; the zod schema is built from it where it runs. */
export type ValueSpec =
  | { type: 'number'; min: number; max: number; integer?: boolean }
  | { type: 'text'; maxLength: number }
  | { type: 'enum'; values: readonly string[] }
  | { type: 'multi'; values: readonly string[] }
  | { type: 'boolean' }
  | { type: 'tri-state' }
  | { type: 'date' }
  | { type: 'coded'; system: 'SNOMED' | 'ICD10' | 'LOINC' | 'ATC' | 'LOCAL'; valueSet: string }
  /** Ranked, coded diagnoses (§7.0.12): each coded (ICD-10 and/or SNOMED) or with an uncoded reason. */
  | { type: 'diagnosis-list'; maxItems: number }
  /** A planned follow-up (§7.0.15). */
  | { type: 'follow-up' }
  /** 24-hour dietary recall by meal: what was eaten, how much, in household units (§7.1). */
  | { type: 'recall' };

export interface FieldDefinition {
  /** Stable forever, e.g. 'derm.lesion.morphology'. */
  id: string;
  label: string;
  helpText?: string;
  workspace: Workspace | 'CORE';
  section: string;
  control: ControlType;
  value: ValueSpec;
  /** UCUM unit — part of the type, not of the label. */
  unit?: string;
  obligation: Obligation;
  /** Required when obligation is 'C'. */
  condition?: Rule;
  provenance: Provenance;
  /** Required for P1/P2/P3: where the value comes from (record path, calculator id, device). */
  provenanceSource?: string;
  storage: Storage;
  /** Carry-forward staleness, ISO-8601 duration (e.g. 'P90D'). */
  staleAfter?: string;
  /** P2 → read-only, never editable. */
  computed?: string;
  visibility?: Rule;
  editable: boolean;
}

export interface FormDefinition {
  id: string;
  version: number;
  workspace: Workspace | 'CORE';
  fields: readonly FieldDefinition[];
}
