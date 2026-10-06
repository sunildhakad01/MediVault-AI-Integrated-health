import { eq, exists, all } from '../fields/rules.ts';
import type { FieldDefinition, FormDefinition } from '../fields/types.ts';

// GENERAL workspace encounter form (brief §7.0.5 common core + the GENERAL vitals column,
// §7.6). Vital-sign observation codes are the LOINC codes of the HL7 FHIR R4 vital-signs
// profile; everything else is stored in the signed version's sections and diagnoses.

const core = (f: Omit<FieldDefinition, 'workspace' | 'editable'> & { editable?: boolean }): FieldDefinition => ({
  workspace: 'CORE',
  editable: true,
  ...f,
});

const vital = (
  id: string,
  label: string,
  loinc: string,
  unit: string,
  min: number,
  max: number,
  integer = false,
): FieldDefinition =>
  core({
    id,
    label,
    section: 'vitals',
    control: 'number-unit',
    value: { type: 'number', min, max, ...(integer && { integer }) },
    unit,
    obligation: 'O',
    provenance: 'P6_AUTHORED',
    storage: { kind: 'observation', code: `LOINC:${loinc}` },
  });

export const GENERAL_ENCOUNTER: FormDefinition = {
  id: 'general.encounter',
  version: 1,
  workspace: 'GENERAL',
  fields: [
    core({
      id: 'core.complaint',
      label: 'Chief complaint',
      section: 'complaint',
      control: 'free-text',
      value: { type: 'text', maxLength: 500 },
      obligation: 'M',
      provenance: 'P6_AUTHORED',
      storage: { kind: 'json', table: 'encounter_sections', path: 'complaint.text', schemaVersion: 1 },
    }),
    core({
      id: 'core.complaint.durationDays',
      label: 'Duration (days)',
      section: 'complaint',
      control: 'duration',
      value: { type: 'number', min: 0, max: 36500, integer: true },
      unit: 'd',
      obligation: 'O',
      provenance: 'P5_SELECTED',
      storage: { kind: 'json', table: 'encounter_sections', path: 'complaint.durationDays', schemaVersion: 1 },
    }),
    vital('vitals.height', 'Height', '8302-2', 'cm', 30, 250),
    {
      ...vital('vitals.weight', 'Weight', '29463-7', 'kg', 0.5, 350),
      // A weight-based dose needs a weight recorded in this encounter (§7.0.3, §7.0.5).
      obligation: 'C',
      condition: eq('rx.weightBasedDrug', true),
      staleAfter: 'P90D',
    },
    core({
      id: 'vitals.bmi',
      label: 'BMI',
      section: 'vitals',
      control: 'number-unit',
      value: { type: 'number', min: 5, max: 150 },
      unit: 'kg/m2',
      obligation: 'O',
      visibility: all(exists('vitals.height'), exists('vitals.weight')),
      provenance: 'P2_COMPUTED',
      provenanceSource: 'calc:bmi@1',
      computed: 'bmi',
      editable: false,
      storage: { kind: 'observation', code: 'LOINC:39156-5' },
    }),
    vital('vitals.bpSystolic', 'Systolic blood pressure', '8480-6', 'mm[Hg]', 40, 300, true),
    vital('vitals.bpDiastolic', 'Diastolic blood pressure', '8462-4', 'mm[Hg]', 20, 200, true),
    vital('vitals.pulse', 'Pulse', '8867-4', '/min', 20, 250, true),
    vital('vitals.respiratoryRate', 'Respiratory rate', '9279-1', '/min', 4, 80, true),
    vital('vitals.temperature', 'Temperature', '8310-5', 'Cel', 30, 45),
    vital('vitals.spo2', 'SpO₂', '59408-5', '%', 50, 100, true),
    vital('vitals.pain', 'Pain (0–10)', '72514-3', '{score}', 0, 10, true),
    core({
      id: 'core.impression',
      label: 'Clinical impression',
      section: 'assessment',
      control: 'free-text',
      value: { type: 'text', maxLength: 2000 },
      obligation: 'R',
      provenance: 'P6_AUTHORED',
      storage: { kind: 'json', table: 'encounter_sections', path: 'assessment.impression', schemaVersion: 1 },
    }),
    core({
      id: 'core.diagnoses',
      label: 'Diagnosis',
      section: 'assessment',
      control: 'coded-search',
      value: { type: 'diagnosis-list', maxItems: 20 },
      obligation: 'M',
      provenance: 'P5_SELECTED',
      storage: { kind: 'column', table: 'diagnoses', column: '*' },
    }),
    core({
      id: 'core.plan',
      label: 'Plan',
      section: 'plan',
      control: 'free-text',
      value: { type: 'text', maxLength: 4000 },
      obligation: 'R',
      provenance: 'P6_AUTHORED',
      storage: { kind: 'json', table: 'encounter_sections', path: 'plan.text', schemaVersion: 1 },
    }),
    core({
      id: 'core.followUp',
      label: 'Follow-up',
      section: 'plan',
      control: 'date',
      value: { type: 'follow-up' },
      obligation: 'O',
      provenance: 'P5_SELECTED',
      storage: { kind: 'column', table: 'follow_ups', column: '*' },
    }),
  ],
};

/** Every form the API accepts, by id and version (old versions stay readable). */
export const FORMS: Readonly<Record<string, Readonly<Record<number, FormDefinition>>>> = {
  [GENERAL_ENCOUNTER.id]: { [GENERAL_ENCOUNTER.version]: GENERAL_ENCOUNTER },
};

export const currentForm = (workspace: FormDefinition['workspace']): FormDefinition | null =>
  workspace === 'GENERAL' ? GENERAL_ENCOUNTER : null;

export const formById = (id: string, version: number): FormDefinition | null => FORMS[id]?.[version] ?? null;
