import * as React from 'react';
import {
  EXERCISE_REGIONS,
  MODALITIES,
  dosageText,
  rehabPlanProblems,
  type PlanExercise,
  type PlanModality,
  type RehabPlanContent,
} from '@medivault/clinical-core/physio';
import { Button } from '../../ui/button';
import { DateField, Field, Input, Select, Textarea } from '../../ui/field';
import { useApiQuery } from '../../../lib/api/query';
import { apiSend, type Output } from '../../../lib/api/typed';
import { errorMessage, idempotencyKey } from '../../../utils/api';
import { formatDateDMY } from '../../../utils/helpers';
import { human } from '../RecallEditor';

// Rehabilitation Plan Builder (brief §7.5): goals, exercises from the library (or the
// hospital's own) with sets, reps, hold, frequency, intensity, progression and home or
// supervised setting, manual therapy, modalities with parameters, education. The server
// checks the saved draft against the recorded precautions and red flags: a red flag without a
// decision blocks publication, and an exercise that conflicts with a precaution needs a reason.

type Editor = Output<'/v1/physio/encounters/{encounterId}/plan', 'get'>['data'];
type LibraryItem = Output<'/v1/physio/exercises', 'get'>['data']['exercises'][number];

const EMPTY: RehabPlanContent = { goals: [], exercises: [], modalities: [] };
const num = (s: string) => (s.trim() === '' ? undefined : Number(s));
const clean = <T extends object>(o: T): T =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== '')) as T;
const DOSE: Array<[keyof PlanExercise, string]> = [
  ['sets', 'Sets'],
  ['reps', 'Reps'],
  ['holdS', 'Hold (s)'],
  ['perDay', 'Times a day'],
  ['daysPerWeek', 'Days a week'],
  ['durationMin', 'Minutes'],
  ['rpe', 'Effort (RPE 0–10)'],
  ['loadKg', 'Load (kg)'],
];

function PlanVersions({ planId, currentVersionNo }: { planId: string; currentVersionNo: number | null }) {
  const list = useApiQuery('/v1/physio/plans/{planId}/versions', { path: { planId } });
  const { refetch } = list;
  React.useEffect(() => {
    void refetch();
  }, [currentVersionNo, refetch]);
  const [open, setOpen] = React.useState<number | null>(null);
  const detail = useApiQuery(
    '/v1/physio/plans/{planId}/versions/{versionNo}',
    { path: { planId, versionNo: open ?? 0 } },
    { enabled: open !== null },
  );
  const versions = list.data?.data ?? [];
  if (!versions.length) return null;
  return (
    <section aria-labelledby="rehab-versions" className="space-y-2">
      <h4 id="rehab-versions" className="text-sm font-semibold text-gray-900">
        Plan versions
      </h4>
      <ul className="space-y-1 text-sm">
        {versions.map((v) => (
          <li key={v.versionNo} className="flex flex-wrap items-center gap-2">
            <span>
              Version {v.versionNo} · {v.status.toLowerCase()} ·{' '}
              {v.publishedAt ? formatDateDMY(String(v.publishedAt)) : ''}
              {v.reasonForChange ? ` · ${v.reasonForChange}` : ''}
            </span>
            <Button
              variant="ghost"
              size="sm"
              aria-expanded={open === v.versionNo}
              onClick={() => setOpen(open === v.versionNo ? null : v.versionNo)}
            >
              {open === v.versionNo
                ? `Hide exercise plan version ${v.versionNo}`
                : `Changes in exercise plan version ${v.versionNo}`}
            </Button>
          </li>
        ))}
      </ul>
      {open !== null && (
        <ul className="list-disc pl-5 text-sm text-gray-800">
          {(detail.data?.data.changes ?? []).length === 0 && <li>First version</li>}
          {(detail.data?.data.changes ?? []).map((c) => (
            <li key={c.path}>
              {c.label}: {c.kind}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function LibraryPicker({ onAdd }: { onAdd: (x: LibraryItem) => void }) {
  const lib = useApiQuery('/v1/physio/exercises');
  const [region, setRegion] = React.useState('');
  const [text, setText] = React.useState('');
  const all = lib.data?.data.exercises ?? [];
  const shown = all
    .filter(
      (x) =>
        (!region || x.region === region) && (!text.trim() || x.name.toLowerCase().includes(text.trim().toLowerCase())),
    )
    .slice(0, 12);
  return (
    <fieldset className="space-y-2 rounded-xl border border-gray-300 p-3">
      <legend className="px-1 text-sm font-semibold text-gray-900">Add from the exercise library</legend>
      {lib.data?.data.reviewStatus === 'DRAFT_PENDING_CLINICAL_REVIEW' && (
        <p className="text-xs text-gray-700">
          Generic library, pending clinical review — check each exercise and its dose.
        </p>
      )}
      <div className="grid gap-2 sm:grid-cols-2">
        <Field label="Region">
          {(p) => (
            <Select {...p} value={region} onChange={(e) => setRegion(e.target.value)}>
              <option value="">All regions</option>
              {EXERCISE_REGIONS.map((r) => (
                <option key={r} value={r}>
                  {human(r)}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Search exercises">
          {(p) => <Input {...p} value={text} maxLength={60} onChange={(e) => setText(e.target.value)} />}
        </Field>
      </div>
      <ul className="grid gap-1 sm:grid-cols-2">
        {shown.map((x) => (
          <li
            key={x.libraryKey ?? x.customId}
            className="flex items-center justify-between gap-2 rounded-lg bg-gray-50 px-2 py-1 text-sm"
          >
            <span>
              {x.name}{' '}
              <span className="text-xs text-gray-700">
                · {human(x.category)}
                {x.customId ? ' · own' : ''}
              </span>
            </span>
            <Button size="sm" variant="secondary" onClick={() => onAdd(x)}>
              Add {x.name}
            </Button>
          </li>
        ))}
      </ul>
    </fieldset>
  );
}

export function RehabPlanBuilder({
  encounterId,
  patientName,
  assessmentGoals,
}: {
  encounterId: string;
  patientName: string;
  /** SMART goals recorded in the encounter, offered as plan goals. */
  assessmentGoals: string[];
}) {
  const q = useApiQuery(
    '/v1/physio/encounters/{encounterId}/plan',
    { path: { encounterId } },
    { refetchOnMount: 'always', staleTime: 0 },
  );
  const [editor, setEditor] = React.useState<Editor | null>(null);
  const [content, setContent] = React.useState<RehabPlanContent>(EMPTY);
  const [reason, setReason] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [message, setMessage] = React.useState<{ kind: 'error' | 'ok'; text: string } | null>(null);
  const [publishKey, setPublishKey] = React.useState(idempotencyKey);

  if (!editor && q.data && !q.isFetching) {
    const d = q.data.data;
    setEditor(d);
    setContent((d.draft?.content ?? d.current?.content ?? { ...EMPTY, goals: assessmentGoals }) as RehabPlanContent);
  }
  if (!editor) return <p className="text-sm text-gray-700">Loading the exercise plan…</p>;

  const apply = (d: Editor) => {
    setEditor(d);
    setContent((d.draft?.content ?? d.current?.content ?? EMPTY) as RehabPlanContent);
  };
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setMessage(null);
    try {
      await fn();
    } catch (err) {
      const d = (err as { response?: { data?: { error?: { details?: { problems?: string[] } } } } }).response?.data
        ?.error?.details;
      setMessage({
        kind: 'error',
        text: [errorMessage(err) || 'That did not work', ...(d?.problems ?? []).slice(1)].join(' · '),
      });
    } finally {
      setBusy(false);
    }
  };
  const save = () =>
    run(async () => {
      const res = await apiSend('put', '/v1/physio/encounters/{encounterId}/plan', {
        path: { encounterId },
        body: { ...(editor.draft && { version: editor.draft.version }), content } as never,
      });
      apply(res.data);
      setMessage({ kind: 'ok', text: 'Draft saved and checked' });
    });
  const publish = () =>
    run(async () => {
      if (!editor.draft) throw new Error('Save the draft first');
      const res = await apiSend(
        'post',
        '/v1/physio/encounters/{encounterId}/plan/publish',
        {
          path: { encounterId },
          body: {
            version: editor.draft.version,
            ...(editor.draft.versionNo > 1 && { reasonForChange: reason.trim() }),
          },
        },
        { headers: { 'Idempotency-Key': publishKey } },
      );
      apply(res.data);
      setReason('');
      setPublishKey(idempotencyKey());
      setMessage({
        kind: 'ok',
        text: `Version ${res.data.current?.versionNo ?? ''} published — ${patientName} can now see it`,
      });
    });

  const setExercise = (i: number, patch: Partial<PlanExercise>) =>
    setContent((c) => ({ ...c, exercises: c.exercises.map((x, j) => (j === i ? clean({ ...x, ...patch }) : x)) }));
  const setModality = (i: number, patch: Partial<PlanModality>) =>
    setContent((c) => ({ ...c, modalities: c.modalities.map((x, j) => (j === i ? clean({ ...x, ...patch }) : x)) }));
  const addExercise = (x: LibraryItem) =>
    setContent((c) => ({
      ...c,
      exercises: [
        ...c.exercises,
        clean({
          ...(x.libraryKey && { libraryKey: x.libraryKey }),
          ...(x.customId && { customId: x.customId }),
          name: x.name,
          region: x.region as PlanExercise['region'],
          category: x.category as PlanExercise['category'],
          tags: x.tags as PlanExercise['tags'],
          ...x.dosage,
          setting: 'HOME',
          instructions: x.instructions,
        }),
      ],
    }));

  const b = editor.basis;
  const localProblems = rehabPlanProblems(content);
  const blocks = editor.findings.filter((f) => f.severity === 'BLOCK');
  const dirty = JSON.stringify(content) !== JSON.stringify(editor.draft?.content ?? null);
  const conflictsOf = (i: number) => editor.findings.filter((f) => f.exerciseIndex === i);
  const nextVersion = editor.draft?.versionNo ?? (editor.current ? editor.current.versionNo + 1 : 1);

  return (
    <section aria-labelledby="rehab-plan-title" className="space-y-4 rounded-2xl border border-gray-200 bg-white p-4">
      <h3 id="rehab-plan-title" className="text-base font-semibold text-gray-900">
        Exercise plan for {patientName} — version {nextVersion}
        {editor.draft ? ' (draft)' : ''}
      </h3>
      {b.precautions.length > 0 && (
        <div className="rounded-lg border-2 border-amber-600 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <p className="font-semibold">
            Precautions ({b.precautionSource === 'encounter' ? 'from this assessment' : 'from the record'})
          </p>
          <ul className="list-disc pl-5">
            {b.precautions.map((p) => (
              <li key={p.text}>{p.text}</li>
            ))}
          </ul>
        </div>
      )}

      <fieldset className="space-y-2">
        <legend className="text-sm font-semibold text-gray-900">Goals</legend>
        {content.goals.map((g, i) => (
          <div key={i} className="flex items-end gap-2">
            <Field label={`Goal ${i + 1}`} className="flex-1">
              {(p) => (
                <Input
                  {...p}
                  value={g}
                  maxLength={300}
                  onChange={(e) =>
                    setContent((c) => ({ ...c, goals: c.goals.map((x, j) => (j === i ? e.target.value : x)) }))
                  }
                />
              )}
            </Field>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setContent((c) => ({ ...c, goals: c.goals.filter((_, j) => j !== i) }))}
            >
              Remove goal {i + 1}
            </Button>
          </div>
        ))}
        <div className="flex flex-wrap gap-2">
          <Button
            variant="secondary"
            size="sm"
            disabled={content.goals.length >= 10}
            onClick={() => setContent((c) => ({ ...c, goals: [...c.goals, ''] }))}
          >
            Add goal
          </Button>
          {assessmentGoals.length > 0 && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() =>
                setContent((c) => ({
                  ...c,
                  goals: [...new Set([...c.goals.filter(Boolean), ...assessmentGoals])].slice(0, 10),
                }))
              }
            >
              Use the assessment goals
            </Button>
          )}
        </div>
      </fieldset>

      <LibraryPicker onAdd={addExercise} />

      <div className="space-y-3">
        {content.exercises.map((x, i) => {
          const conflicts = conflictsOf(i);
          return (
            <fieldset key={i} className="space-y-2 rounded-xl border border-gray-300 p-3">
              <legend className="px-1 text-sm font-medium text-gray-900">
                {i + 1}. {x.name}{' '}
                <span className="text-xs text-gray-700">
                  ({human(x.region)} · {human(x.category)})
                </span>
              </legend>
              <p className="text-xs text-gray-700">{dosageText(x) || 'No dose yet'}</p>
              <div className="grid gap-2 sm:grid-cols-4">
                {DOSE.map(([k, label]) => (
                  <Field key={k} label={label}>
                    {(p) => (
                      <Input
                        {...p}
                        inputMode="decimal"
                        value={(x[k] as number | undefined) ?? ''}
                        onChange={(e) => setExercise(i, { [k]: num(e.target.value) })}
                      />
                    )}
                  </Field>
                ))}
              </div>
              <div className="grid gap-2 sm:grid-cols-[10rem_1fr_1fr]">
                <Field label="Setting">
                  {(p) => (
                    <Select
                      {...p}
                      value={x.setting}
                      onChange={(e) => setExercise(i, { setting: e.target.value as PlanExercise['setting'] })}
                    >
                      <option value="HOME">Home</option>
                      <option value="SUPERVISED">Supervised</option>
                    </Select>
                  )}
                </Field>
                <Field label="Progression criteria">
                  {(p) => (
                    <Input
                      {...p}
                      value={x.progression ?? ''}
                      maxLength={300}
                      onChange={(e) => setExercise(i, { progression: e.target.value })}
                    />
                  )}
                </Field>
                <Field label="Care points">
                  {(p) => (
                    <Input
                      {...p}
                      value={x.precautions ?? ''}
                      maxLength={300}
                      onChange={(e) => setExercise(i, { precautions: e.target.value })}
                    />
                  )}
                </Field>
              </div>
              <Field label="Instructions for the patient">
                {(p) => (
                  <Textarea
                    {...p}
                    rows={2}
                    maxLength={1000}
                    value={x.instructions ?? ''}
                    onChange={(e) => setExercise(i, { instructions: e.target.value })}
                  />
                )}
              </Field>
              {conflicts.map((f) => (
                <p
                  key={f.message}
                  role={f.severity === 'BLOCK' ? 'alert' : undefined}
                  className={`rounded-lg border-2 px-3 py-2 text-sm ${f.severity === 'BLOCK' ? 'border-red-700 bg-red-50 text-red-900' : 'border-amber-600 bg-amber-50 text-amber-900'}`}
                >
                  {f.message}
                </p>
              ))}
              {(conflicts.length > 0 || x.conflictReason) && (
                <Field
                  label="Reason to keep it despite the precaution"
                  help="At least 10 characters; recorded with the plan"
                >
                  {(p) => (
                    <Input
                      {...p}
                      value={x.conflictReason ?? ''}
                      maxLength={500}
                      onChange={(e) => setExercise(i, { conflictReason: e.target.value })}
                    />
                  )}
                </Field>
              )}
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setContent((c) => ({ ...c, exercises: c.exercises.filter((_, j) => j !== i) }))}
              >
                Remove {x.name}
              </Button>
            </fieldset>
          );
        })}
      </div>

      <fieldset className="space-y-2">
        <legend className="text-sm font-semibold text-gray-900">Modalities</legend>
        {content.modalities.map((m, i) => (
          <div key={i} className="grid gap-2 sm:grid-cols-[9rem_1fr_2fr_6rem_6rem_auto] sm:items-end">
            <Field label="Modality">
              {(p) => (
                <Select
                  {...p}
                  value={m.type}
                  onChange={(e) => setModality(i, { type: e.target.value as PlanModality['type'] })}
                >
                  {MODALITIES.map((t) => (
                    <option key={t} value={t}>
                      {t === 'IFT' || t === 'TENS' || t === 'SWD' || t === 'EMS' ? t : human(t)}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Region">
              {(p) => (
                <Input
                  {...p}
                  value={m.region ?? ''}
                  maxLength={100}
                  onChange={(e) => setModality(i, { region: e.target.value })}
                />
              )}
            </Field>
            <Field label="Parameters">
              {(p) => (
                <Input
                  {...p}
                  value={m.parameters}
                  maxLength={300}
                  onChange={(e) => setModality(i, { parameters: e.target.value })}
                />
              )}
            </Field>
            <Field label="Minutes">
              {(p) => (
                <Input
                  {...p}
                  inputMode="numeric"
                  value={m.durationMin ?? ''}
                  onChange={(e) => setModality(i, { durationMin: num(e.target.value) })}
                />
              )}
            </Field>
            <Field label="Per week">
              {(p) => (
                <Input
                  {...p}
                  inputMode="numeric"
                  value={m.sessionsPerWeek ?? ''}
                  onChange={(e) => setModality(i, { sessionsPerWeek: num(e.target.value) })}
                />
              )}
            </Field>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setContent((c) => ({ ...c, modalities: c.modalities.filter((_, j) => j !== i) }))}
            >
              Remove modality {i + 1}
            </Button>
          </div>
        ))}
        <Button
          variant="secondary"
          size="sm"
          disabled={content.modalities.length >= 10}
          onClick={() => setContent((c) => ({ ...c, modalities: [...c.modalities, { type: 'HEAT', parameters: '' }] }))}
        >
          Add modality
        </Button>
      </fieldset>

      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Manual therapy">
          {(p) => (
            <Textarea
              {...p}
              rows={2}
              maxLength={1000}
              value={content.manualTherapy ?? ''}
              onChange={(e) => setContent((c) => clean({ ...c, manualTherapy: e.target.value }))}
            />
          )}
        </Field>
        <Field label="Advice and education">
          {(p) => (
            <Textarea
              {...p}
              rows={2}
              maxLength={1000}
              value={content.education ?? ''}
              onChange={(e) => setContent((c) => clean({ ...c, education: e.target.value }))}
            />
          )}
        </Field>
        <Field label="Review date">
          {(p) => (
            <DateField
              {...p}
              value={content.reviewDate ?? ''}
              onChange={(e) => setContent((c) => clean({ ...c, reviewDate: e.target.value }))}
            />
          )}
        </Field>
      </div>

      {editor.findings
        .filter((f) => f.exerciseIndex === undefined)
        .map((f) => (
          <p
            key={f.message}
            role="alert"
            className="rounded-lg border-2 border-red-700 bg-red-50 px-3 py-2 text-sm text-red-900"
          >
            <strong>Cannot publish</strong> — {f.message}
          </p>
        ))}
      {dirty && localProblems.length > 0 && (
        <ul className="list-disc pl-5 text-sm text-red-800">
          {localProblems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-end gap-2">
        <Button variant="secondary" onClick={save} loading={busy} disabled={localProblems.length > 0}>
          Save draft
        </Button>
        {editor.draft && editor.draft.versionNo > 1 && (
          <Field
            label="Why the plan changed"
            help="Required for a new version (at least 10 characters)"
            className="min-w-[18rem] flex-1"
          >
            {(p) => <Input {...p} value={reason} maxLength={1000} onChange={(e) => setReason(e.target.value)} />}
          </Field>
        )}
        <Button
          onClick={publish}
          loading={busy}
          disabled={
            !editor.draft || dirty || blocks.length > 0 || (editor.draft.versionNo > 1 && reason.trim().length < 10)
          }
        >
          Publish exercise plan for {patientName}
        </Button>
      </div>
      {dirty && (
        <p className="text-xs text-gray-700">Save the draft to check it against the precautions before publishing.</p>
      )}
      {message && (
        <p
          role={message.kind === 'error' ? 'alert' : 'status'}
          className={`text-sm ${message.kind === 'error' ? 'text-red-700' : 'text-teal-800'}`}
        >
          {message.text}
        </p>
      )}
      {editor.planId && <PlanVersions planId={editor.planId} currentVersionNo={editor.current?.versionNo ?? null} />}
    </section>
  );
}
