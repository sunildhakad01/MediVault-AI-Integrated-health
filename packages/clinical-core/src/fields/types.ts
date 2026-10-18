import type { Rule } from './rules.ts';

// Field registry types (brief §7.0.3). Field definitions are code — typed, reviewed in PRs,
// versioned — and every encounter stores the form definition version it was captured with.

/** M Mandatory · C Conditional (required when `condition` holds) · R Recommended · O Optional */
export type Obligation = 'M' | 'C' | 'R' | 'O';

export type Provenance =
  | 'P1_INHERITED'
  | 'P2_COMPUTED'
  | 'P3_DEVICE'
  | 'P4_PATIENT_REPORTED'
  | 'P5_SELECTED'
  | 'P6_AUTHORED'
  /** Authored text the clinician inserted from an AI draft (Phase 11.11); never a field's default. */
  | 'P6_AI_ASSISTED';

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
  | 'free-text'
  /** A table of structured rows (ValueSpec 'rows'). */
  | 'rows'
  /** Annotations on a diagram configuration (ValueSpec 'diagram', brief §7.0.7). */
  | 'diagram';

export type Storage =
  | { kind: 'observation'; code: string }
  | { kind: 'column'; table: string; column: string }
  | { kind: 'json'; table: string; path: string; schemaVersion: number };

/** A cell of a 'rows' value: one primitive value per column. */
export type CellSpec =
  | { type: 'number'; min: number; max: number; integer?: boolean }
  | { type: 'text'; maxLength: number }
  | { type: 'enum'; values: readonly string[] }
  | { type: 'date' }
  | { type: 'boolean' };

export interface ColumnSpec {
  id: string;
  label: string;
  value: CellSpec;
  unit?: string;
  required?: boolean;
  /** Required when another column of the row holds one of these values. */
  requiredWhen?: { column: string; values: readonly string[] };
  /** Required unless another column of the row holds one of these values (e.g. side, except axial joints). */
  requiredUnless?: { column: string; values: readonly string[] };
  /** Must be empty when another column of the row holds one of these values. */
  forbiddenWhen?: { column: string; values: readonly string[] };
  /** The allowed values depend on another column (e.g. a movement belongs to its joint). */
  allowedBy?: { column: string; map: Readonly<Record<string, readonly string[]>> };
}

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
  | { type: 'recall' }
  /**
   * A table of structured rows. `unique` columns identify a row (no two rows share them);
   * `exclusive` is a value that must stand alone (e.g. "none" in a checklist).
   */
  | {
      type: 'rows';
      columns: readonly ColumnSpec[];
      maxRows: number;
      unique?: readonly string[];
      exclusive?: { column: string; value: string };
    }
  /** Structured annotations (with coordinates) on a registered diagram configuration (§7.0.7). */
  | { type: 'diagram'; diagram: string };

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
