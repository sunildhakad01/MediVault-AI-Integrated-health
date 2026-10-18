// Encounter content: from a validated form draft to the rows of a signed version, and back.
// Pure functions — the routes do the I/O. The content hash covers exactly what the signing
// transaction writes (sections, diagnoses, observations, follow-up, computed values and the
// carry-forward confirmations), as canonical JSON (brief §7.0.4).
import { createHash } from 'node:crypto';
import { computeValues, type ComputeFacts, type ComputedValue } from '@medivault/clinical-core/fields';
import type {
  DiagnosisEntry,
  FieldDefinition,
  FollowUpEntry,
  FormDefinition,
  Provenance,
} from '@medivault/clinical-core/fields';
import { canonicalJSON } from '../../platform/audit/chain.ts';

export type { ComputedValue };

/** The version section holding every computed value with its calculator, version and inputs (§7.0.8). */
export const COMPUTED_SECTION = '_computed';
/** Which free-text fields were filled from an AI draft (Phase 11.11). */
export const AI_ASSISTANCE_SECTION = '_ai_assistance';

export interface SectionRow {
  sectionKey: string;
  schemaVersion: number;
  content: Record<string, unknown>;
}
export interface ObservationRow {
  fieldId: string;
  codeSystem: 'LOINC' | 'SNOMED' | 'LOCAL';
  code: string;
  display: string;
  valueNumeric: number;
  unit: string | null;
  provenance: Provenance;
}

export interface VersionContent {
  sections: SectionRow[];
  diagnoses: DiagnosisEntry[];
  observations: ObservationRow[];
  followUp: FollowUpEntry | null;
  computed: Record<string, ComputedValue>;
  /** Count of recorded values per provenance class (§7.0.3 provenance telemetry). */
  provenance: Partial<Record<Provenance, number>>;
}

const observationCode = (f: FieldDefinition): Pick<ObservationRow, 'codeSystem' | 'code'> => {
  const code = f.storage.kind === 'observation' ? f.storage.code : `LOCAL:${f.id}`;
  const [system, value] = code.split(':') as [string, string];
  return { codeSystem: system === 'LOINC' || system === 'SNOMED' ? system : 'LOCAL', code: value };
};

/**
 * Of the fields marked AI-assisted, those that may be: free text written by the clinician
 * (P6_AUTHORED) that holds a value. Anything else is dropped, never trusted from the client.
 */
export function aiAssistedFields(
  form: FormDefinition,
  values: Record<string, unknown>,
  marked: readonly string[],
): string[] {
  const byId = new Map(form.fields.map((f) => [f.id, f]));
  return [...new Set(marked)].filter((id) => {
    const f = byId.get(id);
    const v = values[id];
    return (
      !!f && f.control === 'free-text' && f.provenance === 'P6_AUTHORED' && typeof v === 'string' && v.trim() !== ''
    );
  });
}

/** Splits validated values into the rows of a version. */
export function buildContent(
  form: FormDefinition,
  values: Record<string, unknown>,
  facts?: ComputeFacts,
  /** Free-text fields the clinician filled from an AI draft (Phase 11.11). */
  aiAssisted: readonly string[] = [],
): VersionContent {
  const assisted = new Set(aiAssistedFields(form, values, aiAssisted));
  const computed = computeValues(form, values, facts);
  const sections = new Map<string, SectionRow>();
  const content: VersionContent = {
    sections: [],
    diagnoses: [],
    observations: [],
    followUp: null,
    computed,
    provenance: {},
  };
  const count = (p: Provenance) => (content.provenance[p] = (content.provenance[p] ?? 0) + 1);

  for (const f of form.fields) {
    const v = f.computed ? computed[f.id]?.value : values[f.id];
    if (v === undefined || v === null) continue;
    count(assisted.has(f.id) ? 'P6_AI_ASSISTED' : f.provenance);
    if (f.storage.kind === 'observation') {
      content.observations.push({
        fieldId: f.id,
        ...observationCode(f),
        display: f.label,
        valueNumeric: v as number,
        unit: f.unit ?? null,
        provenance: f.provenance,
      });
    } else if (f.storage.kind === 'json' && !f.computed) {
      const key = f.section;
      const s = sections.get(key) ?? { sectionKey: key, schemaVersion: f.storage.schemaVersion, content: {} };
      s.content[f.id] = v;
      sections.set(key, s);
    } else if (f.storage.table === 'diagnoses') {
      content.diagnoses = v as DiagnosisEntry[];
    } else if (f.storage.table === 'follow_ups') {
      content.followUp = v as FollowUpEntry;
    }
  }
  content.sections = [...sections.values()];
  // Which fields came from an AI draft is part of the signed content (and its hash).
  if (assisted.size)
    content.sections.push({ sectionKey: AI_ASSISTANCE_SECTION, schemaVersion: 1, content: { fields: [...assisted] } });
  if (Object.keys(computed).length)
    content.sections.push({
      sectionKey: COMPUTED_SECTION,
      schemaVersion: 1,
      content: computed as unknown as Record<string, unknown>,
    });
  return content;
}

export interface HashInput {
  encounter: {
    id: string;
    patientId: string;
    hospitalId: string;
    clinicianId: string;
    workspace: string;
    type: string;
    appointmentId: string | null;
  };
  form: { id: string; version: number };
  versionNo: number;
  amendsVersionId: string | null;
  amendmentReason: string | null;
  content: VersionContent;
  allergyReview: { id: string; outcome: string; reviewedAt: Date } | null;
  medicationsReviewedAt: Date | null;
  signedBy: string;
}

export const contentHash = (h: HashInput): string => createHash('sha256').update(canonicalJSON(h)).digest('hex');

/** Field values and computed values of a signed version, rebuilt from its rows (for viewing and diffing). */
export function versionValues(
  form: FormDefinition,
  rows: {
    sections: Array<{ sectionKey?: string; content: unknown }>;
    diagnoses: Array<DiagnosisEntry & { position: number }>;
    observations: Array<{ codeSystem: string; code: string; valueNumeric: unknown; provenance?: string }>;
    followUp: FollowUpEntry | null;
  },
): { values: Record<string, unknown>; computed: Record<string, ComputedValue> } {
  const values: Record<string, unknown> = {};
  let computed: Record<string, ComputedValue> = {};
  const computedIds = new Set(form.fields.filter((f) => f.computed).map((f) => f.id));
  for (const s of rows.sections) {
    if (s.sectionKey === COMPUTED_SECTION) computed = { ...(s.content as Record<string, ComputedValue>) };
    else if (s.sectionKey === AI_ASSISTANCE_SECTION) continue;
    else
      for (const [k, v] of Object.entries(s.content as Record<string, unknown>)) if (!computedIds.has(k)) values[k] = v;
  }
  for (const f of form.fields) {
    if (f.computed) {
      // Versions signed before the computed section existed kept computed values as observations.
      if (!computed[f.id] && f.storage.kind === 'observation') {
        const { codeSystem, code } = observationCode(f);
        const o = rows.observations.find(
          (x) => x.codeSystem === codeSystem && x.code === code && x.provenance === 'P2_COMPUTED',
        );
        if (o && o.valueNumeric !== null)
          computed[f.id] = { value: Number(o.valueNumeric), calcId: f.computed, calcVersion: 1, inputs: {} };
      }
      continue;
    }
    if (f.storage.kind === 'observation') {
      const { codeSystem, code } = observationCode(f);
      const o = rows.observations.find(
        (x) => x.codeSystem === codeSystem && x.code === code && x.provenance !== 'P2_COMPUTED',
      );
      if (o && o.valueNumeric !== null) values[f.id] = Number(o.valueNumeric);
    } else if (f.storage.kind === 'column' && f.storage.table === 'diagnoses' && rows.diagnoses.length) {
      values[f.id] = [...rows.diagnoses]
        .sort((a, b) => a.position - b.position)
        .map(({ rank, certainty, icd10Code, snomedCode, display, freeText, uncodedReason }) =>
          Object.fromEntries(
            Object.entries({ rank, certainty, icd10Code, snomedCode, display, freeText, uncodedReason }).filter(
              ([, x]) => x !== null && x !== undefined,
            ),
          ),
        );
    } else if (f.storage.kind === 'column' && f.storage.table === 'follow_ups' && rows.followUp) {
      values[f.id] = rows.followUp;
    }
  }
  return { values, computed };
}
