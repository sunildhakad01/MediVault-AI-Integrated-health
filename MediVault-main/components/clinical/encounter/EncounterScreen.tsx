import * as React from 'react';
import dynamic from 'next/dynamic';
import { bmiBandIn } from '@medivault/clinical-core/calc';
import {
  checkDraft,
  evaluateObligations,
  computeValues,
  type ComputeFacts,
  type FieldDefinition,
  type FormDefinition,
} from '@medivault/clinical-core/fields';
import { dermContexts } from '@medivault/clinical-core/derm/contexts';
import { useFormDefinition } from '../../../lib/forms';
import { Button } from '../../ui/button';
import { ErrorState, Skeleton } from '../../ui/states';
import { requestIdOf, usePatientQuery } from '../../../lib/api/query';
import { apiSend } from '../../../lib/api/typed';
import { useAutosave } from '../../../lib/offline/useAutosave';
import { useUnsavedGuard } from '../../../lib/offline/useUnsavedGuard';
import { LeaveUnsavedDialog, RestoredDraftNotice, SaveIndicator } from '../../offline/SaveStatus';
import { formatDateDMY } from '../../../utils/helpers';
import { errorMessage } from '../../../utils/api';
import { ComputedValue, FieldRenderer, WithCarried, type CarriedInfo } from '../fields';
import { AllergiesCard, MedicinesCard } from './CarryForward';
import { NutritionSummaryCard } from './NutritionSummary';
import { SignPanel, VersionHistory } from './SignPanel';
import type { EncounterContext, EncounterView } from './types';

// Each workspace uses one of these: loaded when its step opens (bundle budget, Phase 8.10).
const PrescriptionBuilder = dynamic(() => import('./PrescriptionBuilder').then((m) => m.PrescriptionBuilder), {
  ssr: false,
  loading: () => <Skeleton lines={6} />,
});
// The AI draft panel (Phase 11.11) loads only when a step with free-text fields is open.
const AiDraftPanel = dynamic(() => import('./AiDraftPanel'), { ssr: false, loading: () => <Skeleton lines={3} /> });
const DietPlanBuilder = dynamic(() => import('./DietPlanBuilder').then((m) => m.DietPlanBuilder), {
  ssr: false,
  loading: () => <Skeleton lines={8} />,
});
const PhysioBanners = dynamic(() => import('./PhysioSummary').then((m) => m.PhysioBanners), { ssr: false });
const PhysioProgressCard = dynamic(() => import('./PhysioSummary').then((m) => m.PhysioProgressCard), {
  ssr: false,
});
const loading4 = () => <Skeleton lines={4} />;
const InstrumentPanel = dynamic(() => import('./PsychPanels').then((m) => m.InstrumentPanel), {
  ssr: false,
  loading: loading4,
});
const SafetyPlanEditor = dynamic(() => import('./PsychPanels').then((m) => m.SafetyPlanEditor), {
  ssr: false,
  loading: loading4,
});
const ProcessNotesPanel = dynamic(() => import('./PsychPanels').then((m) => m.ProcessNotesPanel), {
  ssr: false,
  loading: loading4,
});
const PsychRiskBanner = dynamic(() => import('./PsychPanels').then((m) => m.PsychRiskBanner), { ssr: false });
const PsychSummaryCard = dynamic(() => import('./PsychPanels').then((m) => m.PsychSummaryCard), { ssr: false });
const TreatmentPlanBuilder = dynamic(() => import('./TreatmentPlanBuilder').then((m) => m.TreatmentPlanBuilder), {
  ssr: false,
  loading: () => <Skeleton lines={8} />,
});
const RehabPlanBuilder = dynamic(() => import('./RehabPlanBuilder').then((m) => m.RehabPlanBuilder), {
  ssr: false,
  loading: () => <Skeleton lines={8} />,
});
const LesionsPanel = dynamic(() => import('./DermPanels').then((m) => m.LesionsPanel), {
  ssr: false,
  loading: () => <Skeleton lines={6} />,
});
const PhotoPanel = dynamic(() => import('./DermPanels').then((m) => m.PhotoPanel), {
  ssr: false,
  loading: () => <Skeleton lines={6} />,
});
const DermSummaryCard = dynamic(() => import('./DermPanels').then((m) => m.DermSummaryCard), { ssr: false });
const loading8 = () => <Skeleton lines={8} />;
const OdontogramPanel = dynamic(() => import('./DentalPanels').then((m) => m.OdontogramPanel), {
  ssr: false,
  loading: loading8,
});
const PerioPanel = dynamic(() => import('./DentalPanels').then((m) => m.PerioPanel), { ssr: false, loading: loading8 });
const ProceduresPanel = dynamic(() => import('./DentalPanels').then((m) => m.ProceduresPanel), {
  ssr: false,
  loading: loading8,
});
const DentalBanners = dynamic(() => import('./DentalPanels').then((m) => m.DentalBanners), { ssr: false });
const DentalSummaryCard = dynamic(() => import('./DentalPanels').then((m) => m.DentalSummaryCard), { ssr: false });

// The encounter screen (brief §7.0.16): Review → Record → Decide → Sign, not type → submit.
// Left: the patient summary (carried facts with dates). Centre: the current step. The same
// obligation evaluator and value checks as the API run here (packages/clinical-core), and
// the working copy autosaves (device copy at once, server draft every 10 s).

interface StepDef {
  id: string;
  label: string;
  /** Form sections shown in this step, in order. */
  sections: readonly string[];
  /** What else the step holds. */
  extra?:
    | 'carry-forward'
    | 'prescription'
    | 'diet-plan'
    | 'rehab-plan'
    | 'instruments'
    | 'safety-plan'
    | 'process-notes'
    | 'treatment-plan'
    | 'lesions'
    | 'photos'
    | 'odontogram'
    | 'perio'
    | 'procedures'
    | 'sign';
}

// Steps per workspace: GENERAL is Review → Record → Decide → Sign (§7.0.16); NUTRITION follows
// §7.1 (intake & history → anthropometry → screening → computed analysis → diet plan → sign).
const STEPS: Record<string, readonly StepDef[]> = {
  GENERAL: [
    { id: 'review', label: 'Review', sections: [], extra: 'carry-forward' },
    { id: 'record', label: 'Record', sections: ['complaint', 'vitals'] },
    { id: 'decide', label: 'Decide', sections: ['assessment', 'plan'], extra: 'prescription' },
    { id: 'sign', label: 'Sign', sections: [], extra: 'sign' },
  ],
  NUTRITION: [
    { id: 'review', label: 'Review', sections: [], extra: 'carry-forward' },
    { id: 'intake', label: 'Intake & history', sections: ['complaint', 'intake', 'dietary', 'pattern', 'lifestyle'] },
    { id: 'anthropometry', label: 'Anthropometry', sections: ['anthropometry'] },
    { id: 'screening', label: 'Screening', sections: ['screening'] },
    { id: 'analysis', label: 'Analysis', sections: ['analysis'] },
    { id: 'plan', label: 'Diet plan', sections: ['assessment', 'plan'], extra: 'diet-plan' },
    { id: 'sign', label: 'Sign', sections: [], extra: 'sign' },
  ],
  // §7.5: assessment (history, precautions, flags) → pain → examination → outcome measures →
  // session record (follow-ups) → impression and exercise plan → sign.
  PHYSIOTHERAPY: [
    { id: 'review', label: 'Review', sections: [], extra: 'carry-forward' },
    { id: 'intake', label: 'Intake & goals', sections: ['intake'] },
    { id: 'safety', label: 'Precautions & flags', sections: ['safety'] },
    { id: 'pain', label: 'Pain & body chart', sections: ['pain'] },
    { id: 'examination', label: 'Examination', sections: ['examination', 'neuro'] },
    { id: 'outcomes', label: 'Outcome measures', sections: ['outcomes'] },
    { id: 'session', label: 'Session', sections: ['session'] },
    { id: 'plan', label: 'Exercise plan', sections: ['assessment', 'plan'], extra: 'rehab-plan' },
    { id: 'sign', label: 'Sign', sections: [], extra: 'sign' },
  ],
  // §7.4: intake → assessment with psychometrics → risk (safety plan) → formulation → session
  // (process notes kept apart) → therapy plan → sign. No prescription for psychology.
  PSYCHOLOGY: [
    { id: 'review', label: 'Review', sections: [], extra: 'carry-forward' },
    { id: 'intake', label: 'Intake', sections: ['intake', 'trauma'] },
    { id: 'assessment', label: 'Assessment & measures', sections: ['assessment'], extra: 'instruments' },
    { id: 'risk', label: 'Risk & safety plan', sections: ['risk'], extra: 'safety-plan' },
    { id: 'formulation', label: 'Formulation', sections: ['formulation'] },
    { id: 'session', label: 'Session', sections: ['session'], extra: 'process-notes' },
    { id: 'plan', label: 'Therapy plan', sections: ['plan'], extra: 'treatment-plan' },
    { id: 'sign', label: 'Sign', sections: [], extra: 'sign' },
  ],
  // §7.2: intake → examination (body map + lesions) → photography → scores (offered by the
  // diagnosis) → diagnosis and procedure → Dermatology Rx → follow-up → sign.
  DERMATOLOGY: [
    { id: 'review', label: 'Review', sections: [], extra: 'carry-forward' },
    { id: 'intake', label: 'Intake', sections: ['intake'] },
    { id: 'examination', label: 'Examination & lesions', sections: ['examination'], extra: 'lesions' },
    { id: 'photos', label: 'Photography', sections: [], extra: 'photos' },
    { id: 'diagnosis', label: 'Diagnosis & procedure', sections: ['assessment', 'procedure'] },
    { id: 'scores', label: 'Scores', sections: ['scores'] },
    { id: 'rx', label: 'Dermatology Rx', sections: ['systemic', 'advice'], extra: 'prescription' },
    { id: 'follow-up', label: 'Follow-up', sections: ['plan'] },
    { id: 'sign', label: 'Sign', sections: [], extra: 'sign' },
  ],
  // §7.3: history (complaint, pain, trauma) → habits and the mucosal screen → medical flags →
  // odontogram (the record) → periodontal chart → diagnosis and plan → procedures → Dental Rx →
  // follow-up → sign.
  DENTISTRY: [
    { id: 'review', label: 'Review', sections: [], extra: 'carry-forward' },
    { id: 'history', label: 'Dental history', sections: ['history', 'trauma'] },
    { id: 'habits', label: 'Habits & mucosa', sections: ['habits', 'mucosa'] },
    { id: 'medical', label: 'Medical history', sections: ['medical'] },
    { id: 'odontogram', label: 'Odontogram', sections: [], extra: 'odontogram' },
    { id: 'perio', label: 'Periodontal chart', sections: ['perio'], extra: 'perio' },
    { id: 'diagnosis', label: 'Diagnosis & plan', sections: ['assessment', 'plan'] },
    { id: 'procedures', label: 'Procedures', sections: [], extra: 'procedures' },
    { id: 'rx', label: 'Dental Rx', sections: ['advice'], extra: 'prescription' },
    { id: 'follow-up', label: 'Follow-up', sections: ['followup'] },
    { id: 'sign', label: 'Sign', sections: [], extra: 'sign' },
  ],
};
const COLLAPSED: Record<string, string> = {
  vitals: 'Vitals (optional unless marked)',
  trauma: 'Trauma and adversity (sensitive — open only when needed)',
};
/** Collapsed sections that mean something else in another workspace. */
const COLLAPSED_BY_WORKSPACE: Record<string, Record<string, string | null>> = {
  DENTISTRY: { trauma: 'Dental trauma' },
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
  // Free-text fields filled from an AI draft (P6_AI_ASSISTED at signing; Phase 11.11).
  const [aiAssisted, setAiAssisted] = React.useState<string[]>(encounter.aiAssisted ?? []);
  const working = React.useMemo(() => ({ values, aiAssisted }), [values, aiAssisted]);
  const [version, setVersion] = React.useState(encounter.version);
  const [serverMissing, setServerMissing] = React.useState<string[]>(encounter.obligations.missing);
  const steps = STEPS[encounter.workspace] ?? (STEPS.GENERAL as readonly StepDef[]);
  const [step, setStep] = React.useState<string>(encounter.status === 'SIGNED' ? 'sign' : 'review');
  const formKey = `encounter:${encounter.id}`;
  const autosave = useAutosave({
    formKey,
    value: working,
    ready: true,
    serverWrite: (v) => ({
      method: 'PUT',
      url: `/v1/encounters/${encounter.id}/draft`,
      body: { version, values: v.values, aiAssisted: v.aiAssisted },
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
  const facts: ComputeFacts = {
    sex: ctx.patient.sex === 'female' || ctx.patient.sex === 'male' ? ctx.patient.sex : null,
    ageYears: ctx.patient.ageYears,
  };
  // Server facts (e.g. a per-kg dose in the prescription) can add required fields.
  // Dermatology scores are offered by the visit's diagnoses (the API adds the same fact).
  const derm = encounter.workspace === 'DERMATOLOGY' ? { 'derm.contexts': dermContexts(values['core.diagnoses']) } : {};
  const local = evaluateObligations(form, {
    fields: { ...values, 'encounter.type': encounter.type, ...derm },
    actor: {},
    patient: facts,
  });
  const computed = computeValues(form, values, facts);
  const missing = [
    ...new Set([...local.missing, ...serverMissing.filter((id) => values[id] === undefined || values[id] === null)]),
  ];
  const labels = Object.fromEntries(form.fields.map((f) => [f.id, f.label]));
  async function saveDraft(): Promise<number> {
    const res = await apiSend('put', '/v1/encounters/{id}/draft', {
      path: { id: encounter.id },
      body: { version, values, aiAssisted },
    });
    setVersion(res.data.version);
    setServerMissing(res.data.obligations.missing);
    await autosave.markSaved(working);
    return res.data.version;
  }

  const set = (id: string) => (v: unknown) =>
    setValues((cur) => {
      const empty = v === null || v === undefined || (Array.isArray(v) && v.length === 0);
      // An emptied field is absent, never stored as null or "" (no value ≠ a value).
      return empty ? Object.fromEntries(Object.entries(cur).filter(([k]) => k !== id)) : { ...cur, [id]: v };
    });

  const renderField = (f: FieldDefinition) => {
    if (local.hidden.includes(f.id)) return null;
    if (f.computed) {
      const v = computed[f.id]?.value ?? null;
      const band = f.computed === 'bmi' && v !== null ? bmiBandIn(v) : null;
      return (
        <ComputedValue
          key={f.id}
          label={f.label}
          value={v}
          unit={f.unit}
          calcId={f.computed}
          note={
            band?.ok
              ? `${band.value} — ${f.helpText ?? 'Asian-Indian cut-offs: overweight ≥ 23, obesity ≥ 25'}`
              : (f.helpText ?? null)
          }
        />
      );
    }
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
            aiAssisted: aiAssisted.includes(f.id),
          }}
        />
      </WithCarried>
    );
  };

  const section = (s: string) => {
    const fields = form.fields.filter((f) => f.section === s);
    const title = COLLAPSED_BY_WORKSPACE[encounter.workspace]?.[s] ?? COLLAPSED[s];
    if (!title)
      return (
        <div key={s} className="space-y-4">
          {fields.map(renderField)}
        </div>
      );
    const open = fields.some((f) => values[f.id] !== undefined || missing.includes(f.id));
    return (
      <details key={s} open={open} className="rounded-xl border border-gray-300 p-3">
        <summary className="cursor-pointer text-sm font-medium text-gray-900">{title}</summary>
        <div className="mt-3 grid gap-4 sm:grid-cols-2">{fields.map(renderField)}</div>
      </details>
    );
  };

  const index = Math.max(
    0,
    steps.findIndex((s) => s.id === step),
  );
  const current = steps[index] as StepDef;
  // Fields an AI draft may go into: free text the clinician writes, in this step (Phase 11.11).
  const draftTargets = form.fields
    .filter(
      (f) =>
        current.sections.includes(f.section) &&
        f.control === 'free-text' &&
        f.provenance === 'P6_AUTHORED' &&
        f.editable &&
        !local.hidden.includes(f.id),
    )
    .map((f) => ({ id: f.id, label: f.label }));
  const insertDraft = (fieldId: string, text: string) => {
    const before = values[fieldId];
    set(fieldId)(typeof before === 'string' && before.trim() ? `${before}\n\n${text}` : text);
    setAiAssisted((cur) => (cur.includes(fieldId) ? cur : [...cur, fieldId]));
  };
  const [navError, setNavError] = React.useState<string | null>(null);
  /** Steps that read the server copy (plan guards, sign-off) first save the working copy. */
  const goTo = async (id: string) => {
    const target = steps.find((x) => x.id === id);
    setNavError(null);
    if (
      target &&
      [
        'diet-plan',
        'rehab-plan',
        'treatment-plan',
        'safety-plan',
        'instruments',
        'prescription',
        'perio',
        'procedures',
        'sign',
      ].includes(target.extra ?? '') &&
      autosave.dirty
    ) {
      try {
        await saveDraft();
      } catch (err) {
        setNavError(
          errorMessage(err) || 'The encounter could not be saved — the next step may not show your latest entries',
        );
      }
    }
    setStep(id);
  };
  const go = (d: number) => void goTo(steps[Math.min(steps.length - 1, Math.max(0, index + d))]?.id ?? step);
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
      <div className="space-y-4">
        <Summary ctx={ctx} />
        {encounter.workspace === 'NUTRITION' && <NutritionSummaryCard patientId={encounter.patientId} />}
        {encounter.workspace === 'PHYSIOTHERAPY' && <PhysioProgressCard patientId={encounter.patientId} />}
        {encounter.workspace === 'PSYCHOLOGY' && <PsychSummaryCard patientId={encounter.patientId} />}
        {encounter.workspace === 'DERMATOLOGY' && <DermSummaryCard patientId={encounter.patientId} />}
        {encounter.workspace === 'DENTISTRY' && <DentalSummaryCard patientId={encounter.patientId} />}
      </div>
      <div className="space-y-4">
        {encounter.workspace === 'PHYSIOTHERAPY' && <PhysioBanners patientId={encounter.patientId} values={values} />}
        {encounter.workspace === 'PSYCHOLOGY' && <PsychRiskBanner encounterId={encounter.id} values={values} />}
        {encounter.workspace === 'DENTISTRY' && <DentalBanners values={values} />}
        <nav aria-label="Encounter steps">
          <ol className="flex flex-wrap gap-2">
            {steps.map((s, i) => (
              <li key={s.id}>
                <Button
                  variant={s.id === step ? 'primary' : 'secondary'}
                  size="sm"
                  aria-current={s.id === step ? 'step' : undefined}
                  onClick={() => void goTo(s.id)}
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
              const r = autosave.restored?.value as unknown;
              // Drafts saved before Phase 11.11 hold the values alone.
              if (r && typeof r === 'object' && 'values' in r) {
                const w = r as { values: Record<string, unknown>; aiAssisted?: string[] };
                setValues(w.values);
                setAiAssisted(w.aiAssisted ?? []);
              } else setValues((r as Record<string, unknown> | undefined) ?? values);
              autosave.dismissRestored();
            }}
            onDiscard={() => void autosave.discardRestored()}
          />
        )}

        {current.extra === 'carry-forward' && (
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
        {navError && (
          <p role="alert" className="text-sm text-red-700">
            {navError}
          </p>
        )}
        {current.sections.length > 0 && (
          <div className="space-y-6 rounded-2xl border border-gray-200 bg-white p-4">
            {current.sections.map(section)}
          </div>
        )}
        {draftTargets.length > 0 && encounter.status !== 'SIGNED' && (
          <AiDraftPanel patientId={encounter.patientId} targets={draftTargets} onInsert={insertDraft} />
        )}
        {current.extra === 'prescription' && (
          <PrescriptionBuilder
            encounterId={encounter.id}
            patientName={ctx.patient.fullName}
            dermatology={encounter.workspace === 'DERMATOLOGY'}
            {...(encounter.workspace === 'DENTISTRY' && { title: 'Dental prescription' })}
            saveEncounter={saveDraft}
          />
        )}
        {current.extra === 'odontogram' && (
          <OdontogramPanel
            encounterId={encounter.id}
            signed={encounter.status === 'SIGNED'}
            patientId={encounter.patientId}
            appointmentId={encounter.appointmentId}
          />
        )}
        {current.extra === 'perio' && (
          <PerioPanel
            encounterId={encounter.id}
            signed={encounter.status === 'SIGNED'}
            values={values}
            ageYears={ctx.patient.ageYears}
          />
        )}
        {current.extra === 'procedures' && (
          <ProceduresPanel encounterId={encounter.id} signed={encounter.status === 'SIGNED'} />
        )}
        {current.extra === 'lesions' && (
          <LesionsPanel encounterId={encounter.id} signed={encounter.status === 'SIGNED'} />
        )}
        {current.extra === 'photos' && (
          <PhotoPanel
            encounterId={encounter.id}
            appointmentId={encounter.appointmentId}
            patientId={encounter.patientId}
            signed={encounter.status === 'SIGNED'}
          />
        )}
        {current.extra === 'diet-plan' && (
          <DietPlanBuilder encounterId={encounter.id} patientName={ctx.patient.fullName} />
        )}
        {current.extra === 'instruments' && (
          <InstrumentPanel encounterId={encounter.id} signed={encounter.status === 'SIGNED'} />
        )}
        {current.extra === 'safety-plan' && (
          <SafetyPlanEditor encounterId={encounter.id} signed={encounter.status === 'SIGNED'} />
        )}
        {current.extra === 'process-notes' && <ProcessNotesPanel encounterId={encounter.id} />}
        {current.extra === 'treatment-plan' && (
          <TreatmentPlanBuilder
            encounterId={encounter.id}
            patientName={ctx.patient.fullName}
            signed={encounter.status === 'SIGNED'}
            goalsFromIntake={
              Array.isArray(values['psych.clientGoals'])
                ? (values['psych.clientGoals'] as Array<{ goal?: string }>).map((g) => g.goal ?? '').filter(Boolean)
                : []
            }
          />
        )}
        {current.extra === 'rehab-plan' && (
          <RehabPlanBuilder
            encounterId={encounter.id}
            patientName={ctx.patient.fullName}
            assessmentGoals={
              Array.isArray(values['physio.goals'])
                ? (values['physio.goals'] as Array<{ goal?: string }>).map((g) => g.goal ?? '').filter(Boolean)
                : []
            }
          />
        )}
        {current.extra === 'sign' && (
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
          <Button onClick={() => go(1)} disabled={index === steps.length - 1}>
            Next: {steps[index + 1]?.label ?? ''}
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
  const form = useFormDefinition(enc.data?.data.form.id ?? '', enc.data?.data.form.version ?? 0);
  if (enc.isPending || ctx.isPending || (enc.isSuccess && form === undefined)) return <Skeleton lines={8} />;
  if (enc.isError || ctx.isError)
    return (
      <ErrorState
        message="This encounter could not be loaded."
        requestId={requestIdOf(enc.error ?? ctx.error)}
        onRetry={() => void Promise.all([enc.refetch(), ctx.refetch()])}
      />
    );
  const e = enc.data.data;
  if (!form) return <ErrorState message="This encounter uses a form this version of the app does not know." />;
  const refresh = () => Promise.all([enc.refetch(), ctx.refetch()]);
  // Keyed by the server version the editor started from, so a reload after a conflict starts clean.
  return <Editor key={`${e.id}:${e.status}`} encounter={e} ctx={ctx.data.data} form={form} refresh={refresh} />;
}
