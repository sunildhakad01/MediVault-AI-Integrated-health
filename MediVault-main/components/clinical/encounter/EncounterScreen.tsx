import * as React from 'react';
import { bmi } from '@medivault/clinical-core/calc';
import {
  checkDraft,
  evaluateObligations,
  type FieldDefinition,
  type FormDefinition,
} from '@medivault/clinical-core/fields';
import { formById } from '@medivault/clinical-core/forms';
import { Button } from '../../ui/button';
import { ErrorState, Skeleton } from '../../ui/states';
import { requestIdOf, usePatientQuery } from '../../../lib/api/query';
import { apiSend } from '../../../lib/api/typed';
import { useAutosave } from '../../../lib/offline/useAutosave';
import { useUnsavedGuard } from '../../../lib/offline/useUnsavedGuard';
import { LeaveUnsavedDialog, RestoredDraftNotice, SaveIndicator } from '../../offline/SaveStatus';
import { formatDateDMY } from '../../../utils/helpers';
import { ComputedValue, FieldRenderer, WithCarried, type CarriedInfo } from '../fields';
import { AllergiesCard, MedicinesCard } from './CarryForward';
import { PrescriptionBuilder } from './PrescriptionBuilder';
import { SignPanel, VersionHistory } from './SignPanel';
import type { EncounterContext, EncounterView } from './types';

// The encounter screen (brief §7.0.16): Review → Record → Decide → Sign, not type → submit.
// Left: the patient summary (carried facts with dates). Centre: the current step. The same
// obligation evaluator and value checks as the API run here (packages/clinical-core), and
// the working copy autosaves (device copy at once, server draft every 10 s).

const STEPS = [
  { id: 'review', label: 'Review' },
  { id: 'record', label: 'Record' },
  { id: 'decide', label: 'Decide' },
  { id: 'sign', label: 'Sign' },
] as const;
type Step = (typeof STEPS)[number]['id'];

const SECTIONS: Record<Step, readonly string[]> = {
  review: [],
  record: ['complaint', 'vitals'],
  decide: ['assessment', 'plan'],
  sign: [],
};

function Summary({ ctx }: { ctx: EncounterContext }) {
  return (
    <aside aria-label="Patient summary" className="space-y-3 rounded-2xl border border-gray-200 bg-white p-4 text-sm">
      <h2 className="text-base font-semibold text-gray-900">Summary</h2>
      <p>
        <span className="font-medium">Allergies: </span>
        {ctx.patient.allergyStatus === 'NOT_YET_ASSESSED'
          ? 'not yet assessed'
          : ctx.patient.allergyStatus === 'NO_KNOWN_ALLERGIES'
            ? 'none known'
            : ctx.allergies.map((a) => a.substanceText).join(', ')}
      </p>
      <p>
        <span className="font-medium">Current medicines: </span>
        {ctx.medications.platform.length + ctx.medications.external.length === 0
          ? ctx.medications.history === 'INSUFFICIENT_HISTORY'
            ? 'insufficient history'
            : 'none'
          : [...ctx.medications.platform, ...ctx.medications.external].map((m) => m.drugText).join(', ')}
      </p>
      {ctx.previous && (
        <p>
          <span className="font-medium">Last encounter: </span>
          {formatDateDMY(String(ctx.previous.signedAt))} · Dr. {ctx.previous.clinicianName}
          {ctx.previous.diagnoses.length ? ` · ${ctx.previous.diagnoses.join('; ')}` : ''}
        </p>
      )}
      {Object.keys(ctx.carried).length > 0 && (
        <div>
          <p className="font-medium">Previous measurements</p>
          <ul className="text-gray-800">
            {Object.entries(ctx.carried).map(([id, c]) => (
              <li key={id}>
                {id.replace('vitals.', '')}: {c.value} {c.unit ?? ''} · {formatDateDMY(String(c.effectiveAt))}
                {c.stale ? ' (out of date)' : ''}
              </li>
            ))}
          </ul>
        </div>
      )}
    </aside>
  );
}

function Editor({
  encounter,
  ctx,
  form,
  refresh,
}: {
  encounter: EncounterView;
  ctx: EncounterContext;
  form: FormDefinition;
  refresh: () => Promise<unknown>;
}) {
  const [values, setValues] = React.useState<Record<string, unknown>>(encounter.values);
  const [version, setVersion] = React.useState(encounter.version);
  const [serverMissing, setServerMissing] = React.useState<string[]>(encounter.obligations.missing);
  const [step, setStep] = React.useState<Step>(encounter.status === 'SIGNED' ? 'sign' : 'review');
  const formKey = `encounter:${encounter.id}`;
  const autosave = useAutosave({
    formKey,
    value: values,
    ready: true,
    serverWrite: (v) => ({
      method: 'PUT',
      url: `/v1/encounters/${encounter.id}/draft`,
      body: { version, values: v },
      coalesceKey: formKey,
      label: 'Encounter draft',
    }),
    onServerSaved: (res) => {
      const d = (res as { data?: EncounterView } | undefined)?.data;
      if (d) {
        setVersion(d.version);
        setServerMissing(d.obligations.missing);
      }
    },
  });
  const guard = useUnsavedGuard(autosave.dirty || autosave.serverState === 'queued');

  const check = checkDraft(form, values);
  // Server facts (e.g. a per-kg dose in the prescription) can add required fields.
  const local = evaluateObligations(form, { fields: values, actor: {}, patient: {} });
  const missing = [
    ...new Set([...local.missing, ...serverMissing.filter((id) => values[id] === undefined || values[id] === null)]),
  ];
  const labels = Object.fromEntries(form.fields.map((f) => [f.id, f.label]));
  const w = values['vitals.weight'];
  const h = values['vitals.height'];
  const bmiValue =
    typeof w === 'number' && typeof h === 'number'
      ? bmi(w, h).ok
        ? Math.round((bmi(w, h) as { value: number }).value * 10) / 10
        : null
      : null;

  async function saveDraft(): Promise<number> {
    const res = await apiSend('put', '/v1/encounters/{id}/draft', {
      path: { id: encounter.id },
      body: { version, values },
    });
    setVersion(res.data.version);
    setServerMissing(res.data.obligations.missing);
    await autosave.markSaved(values);
    return res.data.version;
  }

  const set = (id: string) => (v: unknown) =>
    setValues((cur) => {
      const empty = v === null || v === undefined || (Array.isArray(v) && v.length === 0);
      // An emptied field is absent, never stored as null or "" (no value ≠ a value).
      return empty ? Object.fromEntries(Object.entries(cur).filter(([k]) => k !== id)) : { ...cur, [id]: v };
    });

  const renderField = (f: FieldDefinition) => {
    if (f.computed === 'bmi')
      return <ComputedValue key={f.id} label={f.label} value={bmiValue} unit={f.unit} calcId={f.computed} />;
    const c = ctx.carried[f.id];
    const carried: CarriedInfo | null = c ? { ...c, effectiveAt: String(c.effectiveAt) } : null;
    return (
      <WithCarried key={f.id} carried={carried}>
        <FieldRenderer
          field={f}
          value={values[f.id]}
          onChange={set(f.id)}
          state={{
            required: f.obligation === 'M' || missing.includes(f.id),
            missing: missing.includes(f.id),
            problem: check.errors[f.id] ?? null,
          }}
        />
      </WithCarried>
    );
  };

  const section = (s: string) => {
    const fields = form.fields.filter((f) => f.section === s);
    if (s !== 'vitals')
      return (
        <div key={s} className="space-y-4">
          {fields.map(renderField)}
        </div>
      );
    const open = fields.some((f) => values[f.id] !== undefined || missing.includes(f.id));
    return (
      <details key={s} open={open} className="rounded-xl border border-gray-300 p-3">
        <summary className="cursor-pointer text-sm font-medium text-gray-900">Vitals (optional unless marked)</summary>
        <div className="mt-3 grid gap-4 sm:grid-cols-2">{fields.map(renderField)}</div>
      </details>
    );
  };

  const index = STEPS.findIndex((s) => s.id === step);
  const go = (d: number) => setStep(STEPS[Math.min(STEPS.length - 1, Math.max(0, index + d))]?.id ?? step);
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!e.altKey) return;
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      go(1);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      go(-1);
    }
  };

  return (
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions -- Alt+Arrow step shortcuts for the whole form region
    <div className="grid gap-4 lg:grid-cols-[18rem_1fr]" onKeyDown={onKeyDown}>
      <Summary ctx={ctx} />
      <div className="space-y-4">
        <nav aria-label="Encounter steps">
          <ol className="flex flex-wrap gap-2">
            {STEPS.map((s, i) => (
              <li key={s.id}>
                <Button
                  variant={s.id === step ? 'primary' : 'secondary'}
                  size="sm"
                  aria-current={s.id === step ? 'step' : undefined}
                  onClick={() => setStep(s.id)}
                >
                  {i + 1}. {s.label}
                </Button>
              </li>
            ))}
          </ol>
          <p className="mt-1 text-xs text-gray-600">Alt + ← / → moves between steps.</p>
        </nav>
        <div className="flex flex-wrap items-center gap-3">
          <SaveIndicator
            state={autosave.serverState}
            savedAt={autosave.serverSavedAt}
            error={autosave.error}
            dirty={autosave.dirty}
          />
          {autosave.serverState === 'conflict' && (
            <Button variant="secondary" size="sm" onClick={() => void refresh()}>
              Changed elsewhere — reload
            </Button>
          )}
        </div>
        {autosave.restored && (
          <RestoredDraftNotice
            savedAt={autosave.restored.savedAt}
            onKeep={() => {
              setValues(autosave.restored?.value ?? values);
              autosave.dismissRestored();
            }}
            onDiscard={() => void autosave.discardRestored()}
          />
        )}

        {step === 'review' && (
          <div className="space-y-4">
            <AllergiesCard
              encounterId={encounter.id}
              ctx={ctx}
              reviewedAt={
                encounter.carryForward.allergyReview ? String(encounter.carryForward.allergyReview.reviewedAt) : null
              }
              onChanged={() => void refresh()}
            />
            <MedicinesCard
              encounterId={encounter.id}
              ctx={ctx}
              reviewedAt={
                encounter.carryForward.medicationsReviewedAt
                  ? String(encounter.carryForward.medicationsReviewedAt)
                  : null
              }
              onChanged={() => void refresh()}
            />
          </div>
        )}
        {step !== 'review' && step !== 'sign' && (
          <div className="space-y-6 rounded-2xl border border-gray-200 bg-white p-4">{SECTIONS[step].map(section)}</div>
        )}
        {step === 'decide' && <PrescriptionBuilder encounterId={encounter.id} patientName={ctx.patient.fullName} />}
        {step === 'sign' && (
          <>
            <SignPanel
              encounter={encounter}
              missing={missing}
              labels={labels}
              saveDraft={saveDraft}
              onSigned={() => void refresh()}
            />
            <VersionHistory encounterId={encounter.id} signedVersionNo={encounter.signedVersionNo} />
          </>
        )}
        <div className="flex justify-between">
          <Button variant="secondary" onClick={() => go(-1)} disabled={index === 0}>
            Back
          </Button>
          <Button onClick={() => go(1)} disabled={index === STEPS.length - 1}>
            Next: {STEPS[index + 1]?.label ?? ''}
          </Button>
        </div>
      </div>
      <LeaveUnsavedDialog open={guard.pending !== null} onStay={guard.stay} onLeave={guard.leave} />
    </div>
  );
}

export function EncounterScreen({ patientId, encounterId }: { patientId: string; encounterId: string }) {
  const enc = usePatientQuery(patientId, '/v1/encounters/{id}', { path: { id: encounterId } });
  const ctx = usePatientQuery(patientId, '/v1/encounters/{id}/context', { path: { id: encounterId } });
  if (enc.isPending || ctx.isPending) return <Skeleton lines={8} />;
  if (enc.isError || ctx.isError)
    return (
      <ErrorState
        message="This encounter could not be loaded."
        requestId={requestIdOf(enc.error ?? ctx.error)}
        onRetry={() => void Promise.all([enc.refetch(), ctx.refetch()])}
      />
    );
  const e = enc.data.data;
  const form = formById(e.form.id, e.form.version);
  if (!form) return <ErrorState message="This encounter uses a form this version of the app does not know." />;
  const refresh = () => Promise.all([enc.refetch(), ctx.refetch()]);
  // Keyed by the server version the editor started from, so a reload after a conflict starts clean.
  return <Editor key={`${e.id}:${e.status}`} encounter={e} ctx={ctx.data.data} form={form} refresh={refresh} />;
}
