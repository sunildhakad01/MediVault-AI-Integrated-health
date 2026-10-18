import * as React from 'react';
import dynamic from 'next/dynamic';
import type { Annotation } from '@medivault/clinical-core/diagrams';
import type {
  DiagnosisEntry,
  FieldDefinition,
  Obligation,
  Provenance,
  Recall,
  Row,
} from '@medivault/clinical-core/fields';
import { Button } from '../ui/button';
import { Combobox, type ComboOption } from '../ui/combobox';
import { DateField, Field, Input, Select, Textarea } from '../ui/field';
import { NumberWithUnit, SegmentedControl, ToggleChip } from '../ui/choice';
import { useApiQuery, useDebouncedValue } from '../../lib/api/query';
import { human, RecallEditor } from './RecallEditor';
import { RowsEditor } from './RowsEditor';

// Diagram artwork loads with the first diagram field (bundle budget, Phase 8.10).
const DiagramEditor = dynamic(() => import('../diagrams/DiagramEditor').then((m) => m.DiagramEditor), {
  ssr: false,
  loading: () => <p className="text-sm text-gray-700">Loading the diagram…</p>,
});
import { formatDateDMY } from '../../utils/helpers';

// Building blocks of the clinical field engine (brief §7.0.3, §7.0.6): one renderer for every
// field definition, obligation and provenance badges, carried values with their dates, and
// computed values that cannot be typed over.

/** UCUM codes as people read them. */
export function unitLabel(unit: string | undefined): string {
  const map: Record<string, string> = {
    Cel: '°C',
    'mm[Hg]': 'mmHg',
    // Scores carry their range in the label (e.g. "Pain (0–10)").
    '{score}': '',
    '{level}': '',
    '{persons}': 'people',
    'kg/m2': 'kg/m²',
    d: 'days',
    '/min': '/min',
    'kcal/d': 'kcal/day',
    'mL/d': 'mL/day',
    'g/d': 'g/day',
    'g/kg/d': 'g/kg/day',
    'L/d': 'L/day',
    'h/d': 'h/day',
    'm/s': 'm/s',
    '{falls}': 'falls',
    '{repetitions}': 'repetitions',
  };
  return unit ? (map[unit] ?? unit) : '';
}

export function ObligationBadge({
  obligation,
  required,
  missing,
}: {
  obligation: Obligation;
  required: boolean;
  missing: boolean;
}) {
  if (required)
    return (
      <span
        className={`ml-2 rounded-full px-2 py-0.5 text-xs font-semibold ${missing ? 'bg-red-100 text-red-800' : 'bg-gray-100 text-gray-800'}`}
      >
        {missing ? 'Required — missing' : 'Required'}
      </span>
    );
  if (obligation === 'R')
    return (
      <span className="ml-2 rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-800">Recommended</span>
    );
  return null;
}

const PROVENANCE: Partial<Record<Provenance, string>> = {
  P1_INHERITED: 'Carried forward',
  P2_COMPUTED: 'Computed',
  P3_DEVICE: 'From device',
  P4_PATIENT_REPORTED: 'Patient-reported',
  P6_AI_ASSISTED: 'AI-assisted',
};
export function ProvenanceBadge({ provenance }: { provenance: Provenance }) {
  const label = PROVENANCE[provenance];
  return label ? (
    <span className="ml-2 rounded-full bg-sky-50 px-2 py-0.5 text-xs font-medium text-sky-900">{label}</span>
  ) : null;
}

export interface CarriedInfo {
  value: number;
  unit: string | null;
  effectiveAt: string;
  stale: boolean | null;
}
/** A previous value shown beside the fresh entry — never copied into it (§7.0.6 rule 1). */
export function CarriedValue({ carried }: { carried: CarriedInfo }) {
  return (
    <p className="text-xs text-gray-600">
      Last recorded {carried.value} {unitLabel(carried.unit ?? undefined)} on {formatDateDMY(carried.effectiveAt)}
      {carried.stale && <span className="ml-1 font-semibold text-amber-800">— out of date, measure again</span>}
    </p>
  );
}

export function ComputedValue({
  label,
  value,
  unit,
  calcId,
  note = null,
}: {
  label: string;
  value: number | null;
  unit?: string;
  calcId: string;
  /** e.g. the BMI band and its cut-offs. */
  note?: string | null;
}) {
  return (
    <div className="rounded-xl border border-dashed border-gray-400 bg-gray-50 px-3 py-2">
      <p className="text-sm font-medium text-gray-900">
        {label}
        <ProvenanceBadge provenance="P2_COMPUTED" />
      </p>
      <p className="text-base text-gray-900" aria-live="polite">
        {value === null ? (
          <span className="text-gray-600">Not enough information to calculate yet</span>
        ) : (
          `${value} ${unitLabel(unit)}`
        )}
      </p>
      {note && value !== null && <p className="text-xs text-gray-700">{note}</p>}
      <p className="text-xs text-gray-600">Calculated ({calcId}); not editable</p>
    </div>
  );
}

// ── coded entry ──────────────────────────────────────────────────────────────

export interface CodedPick {
  code: string;
  display: string;
}
/** Search an imported code system; says so plainly when the system has not been imported. */
export function CodedSearch({
  id,
  system,
  value,
  onChange,
  describedBy,
}: {
  id: string;
  system: 'ICD10' | 'SNOMED' | 'LOINC';
  value: CodedPick | null;
  onChange: (v: CodedPick | null) => void;
  describedBy?: string;
}) {
  const [q, setQ] = React.useState('');
  const query = useDebouncedValue(q.trim(), 300);
  const res = useApiQuery('/v1/terminology/search', { query: { system, q: query } }, { enabled: query.length >= 2 });
  const data = res.data?.data;
  const options: ComboOption[] = (data?.concepts ?? []).map((c) => ({
    value: c.code,
    label: `${c.code} — ${c.display}`,
    hint: c.version,
  }));
  const selected = value ? { value: value.code, label: `${value.code} — ${value.display}` } : null;
  return (
    <div className="space-y-1">
      <Combobox
        id={id}
        options={options}
        value={selected}
        onSearch={setQ}
        loading={res.isFetching}
        placeholder={`Search ${system === 'ICD10' ? 'ICD-10' : system} by code or words`}
        emptyText={data && !data.imported ? 'This code system has not been imported yet' : 'No matching codes'}
        aria-describedby={describedBy}
        onChange={(o) => {
          if (!o) return onChange(null);
          const c = data?.concepts.find((x) => x.code === o.value);
          onChange({ code: o.value, display: c?.display ?? o.label });
        }}
      />
      {data && !data.imported && (
        <p className="text-xs text-amber-800">
          No {system === 'ICD10' ? 'ICD-10' : system} codes are loaded yet — record the diagnosis with a reason it is
          uncoded.
        </p>
      )}
    </div>
  );
}

// ── diagnoses ────────────────────────────────────────────────────────────────

const RANKS = [
  { value: 'PRIMARY', label: 'Primary' },
  { value: 'SECONDARY', label: 'Secondary' },
  { value: 'DIFFERENTIAL', label: 'Differential' },
] as const;

export function DiagnosisListEditor({
  value,
  onChange,
}: {
  value: DiagnosisEntry[];
  onChange: (v: DiagnosisEntry[]) => void;
}) {
  const set = (i: number, patch: Partial<DiagnosisEntry>) => {
    const next = value.map((d, j) => {
      if (j !== i) return d;
      // Cleared optional parts are dropped; the name stays (an empty name is reported).
      const merged = Object.entries({ ...d, ...patch }).filter(
        ([k, v]) => v !== undefined && (k === 'display' || v !== ''),
      );
      return Object.fromEntries(merged) as unknown as DiagnosisEntry;
    });
    onChange(next);
  };
  const add = () =>
    onChange([
      ...value,
      { rank: value.some((d) => d.rank === 'PRIMARY') ? 'SECONDARY' : 'PRIMARY', certainty: 'CONFIRMED', display: '' },
    ]);
  return (
    <div className="space-y-3">
      {value.map((d, i) => {
        const coded = d.icd10Code ? { code: d.icd10Code, display: d.display } : null;
        return (
          <fieldset key={i} className="space-y-2 rounded-xl border border-gray-300 p-3">
            <legend className="px-1 text-sm font-medium text-gray-900">Diagnosis {i + 1}</legend>
            <div className="flex flex-wrap items-end gap-3">
              <SegmentedControl label="Rank" options={RANKS} value={d.rank} onChange={(rank) => set(i, { rank })} />
              <SegmentedControl
                label="Certainty"
                options={[
                  { value: 'CONFIRMED', label: 'Confirmed' },
                  { value: 'PROVISIONAL', label: 'Provisional' },
                ]}
                value={d.certainty}
                onChange={(certainty) => set(i, { certainty })}
              />
            </div>
            <Field label="ICD-10 code">
              {(p) => (
                <CodedSearch
                  id={p.id}
                  describedBy={p['aria-describedby']}
                  system="ICD10"
                  value={coded}
                  onChange={(c) =>
                    set(
                      i,
                      c
                        ? { icd10Code: c.code, display: c.display, uncodedReason: undefined }
                        : { icd10Code: undefined },
                    )
                  }
                />
              )}
            </Field>
            {!d.icd10Code && (
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Diagnosis (as written)" required>
                  {(p) => (
                    <Input
                      {...p}
                      value={d.display}
                      maxLength={300}
                      onChange={(e) => set(i, { display: e.target.value })}
                    />
                  )}
                </Field>
                <Field label="Why is it not coded?" required help="e.g. code not found, terminology not loaded">
                  {(p) => (
                    <Input
                      {...p}
                      value={d.uncodedReason ?? ''}
                      maxLength={300}
                      onChange={(e) => set(i, { uncodedReason: e.target.value })}
                    />
                  )}
                </Field>
              </div>
            )}
            <Field label="Note (optional)">
              {(p) => (
                <Input
                  {...p}
                  value={d.freeText ?? ''}
                  maxLength={500}
                  onChange={(e) => set(i, { freeText: e.target.value })}
                />
              )}
            </Field>
            <Button variant="ghost" size="sm" onClick={() => onChange(value.filter((_, j) => j !== i))}>
              Remove diagnosis {i + 1}
            </Button>
          </fieldset>
        );
      })}
      <Button variant="secondary" onClick={add}>
        Add diagnosis
      </Button>
    </div>
  );
}

// ── the renderer ─────────────────────────────────────────────────────────────

export interface FieldState {
  required: boolean;
  missing: boolean;
  problem: string | null;
  /** Text inserted from an AI draft (Phase 11.11): shown as AI-assisted. */
  aiAssisted?: boolean;
}

/** Renders any field definition with its label, badges, carried value and problem. */
export function FieldRenderer({
  field,
  value,
  onChange,
  state,
}: {
  field: FieldDefinition;
  value: unknown;
  onChange: (v: unknown) => void;
  state: FieldState;
}) {
  const label = (
    <>
      {field.label}
      <ObligationBadge obligation={field.obligation} required={state.required} missing={state.missing} />
      <ProvenanceBadge provenance={state.aiAssisted ? 'P6_AI_ASSISTED' : field.provenance} />
    </>
  );
  const spec = field.value;
  if (spec.type === 'diagnosis-list')
    return (
      <section aria-label={field.label} className="space-y-2">
        <h4 className="text-sm font-medium text-gray-900">{label}</h4>
        <DiagnosisListEditor value={Array.isArray(value) ? (value as DiagnosisEntry[]) : []} onChange={onChange} />
        {state.problem && (
          <p role="alert" className="text-sm text-red-700">
            {state.problem}
          </p>
        )}
      </section>
    );
  if (spec.type === 'recall')
    return (
      <section aria-label={field.label} className="space-y-2">
        <h4 className="text-sm font-medium text-gray-900">{label}</h4>
        {field.helpText && <p className="text-xs text-gray-600">{field.helpText}</p>}
        <RecallEditor
          idPrefix={field.id.replace(/\W/g, '-')}
          value={(value ?? null) as Recall | null}
          onChange={onChange}
        />
        {state.problem && (
          <p role="alert" className="text-sm text-red-700">
            {state.problem}
          </p>
        )}
      </section>
    );
  if (spec.type === 'rows' || spec.type === 'diagram')
    return (
      <section aria-label={field.label} className="space-y-2">
        <h4 className="text-sm font-medium text-gray-900">{label}</h4>
        {field.helpText && <p className="text-xs text-gray-600">{field.helpText}</p>}
        {spec.type === 'rows' ? (
          <RowsEditor
            idPrefix={field.id.replace(/\W/g, '-')}
            label={field.label}
            columns={spec.columns}
            maxRows={spec.maxRows}
            value={Array.isArray(value) ? (value as Row[]) : null}
            onChange={onChange}
          />
        ) : (
          <DiagramEditor
            diagram={spec.diagram}
            label={field.label}
            value={Array.isArray(value) ? (value as Annotation[]) : null}
            onChange={onChange}
          />
        )}
        {state.problem && (
          <p role="alert" className="text-sm text-red-700">
            {state.problem}
          </p>
        )}
      </section>
    );
  if (spec.type === 'multi') {
    const chosen = Array.isArray(value) ? (value as string[]) : [];
    // "None" style options are exclusive: choosing one clears the rest, and vice versa.
    const exclusive = (v: string) => /^(none|NONE_IDENTIFIED)$/.test(v);
    const toggle = (v: string, on: boolean) => {
      const next = on
        ? exclusive(v)
          ? [v]
          : [...chosen.filter((x) => !exclusive(x)), v]
        : chosen.filter((x) => x !== v);
      onChange(next.length ? next : null);
    };
    return (
      <fieldset className="space-y-1">
        <legend className="text-sm font-medium text-gray-900">{label}</legend>
        {field.helpText && <p className="text-xs text-gray-600">{field.helpText}</p>}
        <div className="flex flex-wrap gap-2">
          {spec.values.map((v) => (
            <ToggleChip key={v} pressed={chosen.includes(v)} onPressedChange={(on) => toggle(v, on)}>
              {human(v)}
            </ToggleChip>
          ))}
        </div>
        {state.problem && (
          <p role="alert" className="text-sm text-red-700">
            {state.problem}
          </p>
        )}
      </fieldset>
    );
  }
  if (spec.type === 'tri-state' || (spec.type === 'enum' && field.control === 'segmented' && spec.values.length <= 6)) {
    const options = spec.type === 'tri-state' ? (['YES', 'NO', 'UNKNOWN'] as const) : spec.values;
    return (
      <div className="space-y-1">
        <SegmentedControl
          label={`${field.label}${state.missing ? ' (required)' : ''}`}
          options={options.map((v) => ({ value: v, label: human(v) }))}
          value={typeof value === 'string' ? value : null}
          onChange={onChange}
        />
        {field.helpText && <p className="text-xs text-gray-600">{field.helpText}</p>}
        {state.problem && (
          <p role="alert" className="text-sm text-red-700">
            {state.problem}
          </p>
        )}
      </div>
    );
  }
  if (spec.type === 'follow-up') {
    const fu = (value ?? {}) as { dueDate?: string; purpose?: string };
    const update = (patch: Partial<typeof fu>) => {
      const next = { ...fu, ...patch };
      onChange(next.dueDate || next.purpose ? next : null);
    };
    return (
      <fieldset className="grid gap-3 sm:grid-cols-2">
        <legend className="mb-1 text-sm font-medium text-gray-900">{label}</legend>
        <Field label="Due date" error={state.problem}>
          {(p) => (
            <DateField
              {...p}
              value={fu.dueDate ?? ''}
              onChange={(e) => update({ dueDate: e.target.value || undefined })}
            />
          )}
        </Field>
        <Field label="Purpose">
          {(p) => (
            <Input
              {...p}
              value={fu.purpose ?? ''}
              maxLength={300}
              onChange={(e) => update({ purpose: e.target.value || undefined })}
            />
          )}
        </Field>
      </fieldset>
    );
  }
  return (
    <Field label={label} error={state.problem} required={state.required} help={field.helpText}>
      {(p) => {
        switch (spec.type) {
          case 'number':
            return (
              <NumberWithUnit
                {...p}
                value={typeof value === 'number' ? value : null}
                onChange={onChange}
                unit={unitLabel(field.unit)}
                min={spec.min}
                max={spec.max}
                step={spec.integer ? 1 : 'any'}
              />
            );
          case 'text':
            return spec.maxLength > 300 ? (
              <Textarea
                {...p}
                rows={3}
                maxLength={spec.maxLength}
                value={typeof value === 'string' ? value : ''}
                onChange={(e) => onChange(e.target.value || null)}
              />
            ) : (
              <Input
                {...p}
                maxLength={spec.maxLength}
                value={typeof value === 'string' ? value : ''}
                onChange={(e) => onChange(e.target.value || null)}
              />
            );
          case 'date':
            return (
              <DateField
                {...p}
                value={typeof value === 'string' ? value : ''}
                onChange={(e) => onChange(e.target.value || null)}
              />
            );
          case 'enum':
            return (
              <Select
                {...p}
                value={typeof value === 'string' ? value : ''}
                onChange={(e) => onChange(e.target.value || null)}
              >
                <option value="">Not recorded</option>
                {spec.values.map((v) => (
                  <option key={v} value={v}>
                    {human(v)}
                  </option>
                ))}
              </Select>
            );
          case 'boolean':
            return (
              <ToggleChip id={p.id} pressed={value === true} onPressedChange={(on) => onChange(on ? true : null)}>
                {value === true ? 'Yes' : 'No'}
              </ToggleChip>
            );
          default:
            return <p className="text-sm text-gray-700">This field type is not editable here.</p>;
        }
      }}
    </Field>
  );
}

/** The carried line, placed under a field when there is one. */
export function WithCarried({ carried, children }: { carried?: CarriedInfo | null; children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      {children}
      {carried && <CarriedValue carried={carried} />}
    </div>
  );
}
