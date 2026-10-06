import * as React from 'react';
import {
  MODALITIES,
  MODALITY_LABELS,
  REFERRAL_TARGETS,
  treatmentPlanProblems,
  type TreatmentPlanContent,
} from '@medivault/clinical-core/psych';
import { Button } from '../../ui/button';
import { DateField, Field, Input, Select, Textarea } from '../../ui/field';
import { useApiQuery } from '../../../lib/api/query';
import { apiSend } from '../../../lib/api/typed';
import { errorMessage, idempotencyKey } from '../../../utils/api';
import { human } from '../RecallEditor';

// Clinical Treatment Plan (brief §7.4 — replaces the prescription for psychology): modality,
// problem list, SMART goals, frequency and number of sessions, interventions, homework
// approach, recommendations, referrals, risk plan, review date. Versioned with a reason; PDF.

const EMPTY: TreatmentPlanContent = {
  modality: 'CBT',
  problems: [''],
  goals: [''],
  sessionFrequency: '',
  interventions: '',
  referrals: [],
};
const clean = (c: TreatmentPlanContent): TreatmentPlanContent =>
  Object.fromEntries(Object.entries(c).filter(([, v]) => v !== undefined && v !== '')) as TreatmentPlanContent;

function TextList({
  label,
  items,
  onChange,
  disabled,
}: {
  label: string;
  items: string[];
  onChange: (v: string[]) => void;
  disabled: boolean;
}) {
  return (
    <fieldset className="space-y-1">
      <legend className="text-sm font-medium text-gray-900">{label}s</legend>
      {items.map((x, i) => (
        <div key={i} className="flex gap-2">
          <Input
            aria-label={`${label} ${i + 1}`}
            disabled={disabled}
            maxLength={300}
            value={x}
            onChange={(e) => onChange(items.map((y, j) => (j === i ? e.target.value : y)))}
          />
          <Button
            size="sm"
            variant="ghost"
            disabled={disabled}
            onClick={() => onChange(items.filter((_, j) => j !== i))}
          >
            Remove {label.toLowerCase()} {i + 1}
          </Button>
        </div>
      ))}
      {!disabled && (
        <Button size="sm" variant="secondary" disabled={items.length >= 10} onClick={() => onChange([...items, ''])}>
          Add {label.toLowerCase()}
        </Button>
      )}
    </fieldset>
  );
}

export function TreatmentPlanBuilder({
  encounterId,
  patientName,
  goalsFromIntake,
  signed,
}: {
  encounterId: string;
  patientName: string;
  goalsFromIntake: string[];
  signed: boolean;
}) {
  const q = useApiQuery(
    '/v1/psych/encounters/{encounterId}/treatment-plan',
    { path: { encounterId } },
    { refetchOnMount: 'always', staleTime: 0 },
  );
  const [content, setContent] = React.useState<TreatmentPlanContent | null>(null);
  const [reason, setReason] = React.useState('');
  const [msg, setMsg] = React.useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [publishKey, setPublishKey] = React.useState(idempotencyKey);
  const [open, setOpen] = React.useState<number | null>(null);
  const d = q.data?.data;
  const diff = useApiQuery(
    '/v1/psych/treatment-plans/{planId}/versions/{versionNo}',
    { path: { planId: d?.planId ?? '00000000-0000-0000-0000-000000000000', versionNo: open ?? 1 } },
    { enabled: open !== null && !!d?.planId },
  );
  if (!d) return <p className="text-sm text-gray-700">Loading the therapy plan…</p>;
  const base = (d.draft?.content ??
    d.current?.content ?? { ...EMPTY, goals: goalsFromIntake.length ? goalsFromIntake : [''] }) as TreatmentPlanContent;
  const c = content ?? base;
  const dirty = content !== null;
  const local = treatmentPlanProblems(clean(c));
  const set = (patch: Partial<TreatmentPlanContent>) => setContent({ ...c, ...patch });
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setMsg(null);
    try {
      await fn();
    } catch (err) {
      setMsg({ kind: 'error', text: errorMessage(err) || 'That did not work' });
    } finally {
      setBusy(false);
    }
  };
  const save = () =>
    run(async () => {
      await apiSend('put', '/v1/psych/encounters/{encounterId}/treatment-plan', {
        path: { encounterId },
        body: { ...(d.draft && { version: d.draft.version }), content: clean(c) } as never,
      });
      setContent(null);
      await q.refetch();
      setMsg({ kind: 'ok', text: 'Draft saved' });
    });
  const publish = () =>
    run(async () => {
      if (!d.draft) throw new Error('Save the draft first');
      const res = await apiSend(
        'post',
        '/v1/psych/encounters/{encounterId}/treatment-plan/publish',
        {
          path: { encounterId },
          body: { version: d.draft.version, ...(d.draft.versionNo > 1 && { reasonForChange: reason.trim() }) },
        },
        { headers: { 'Idempotency-Key': publishKey } },
      );
      setReason('');
      setPublishKey(idempotencyKey());
      await q.refetch();
      setMsg({
        kind: 'ok',
        text: `Version ${res.data.current?.versionNo ?? ''} published — ${patientName} can now see it`,
      });
    });
  const versionNos = d.current ? Array.from({ length: d.current.versionNo }, (_, i) => i + 1) : [];

  return (
    <section aria-labelledby="treatment-plan" className="space-y-3 rounded-2xl border border-gray-200 bg-white p-4">
      <h3 id="treatment-plan" className="text-base font-semibold text-gray-900">
        Therapy plan for {patientName}
        {d.draft ? ` — version ${d.draft.versionNo} (draft)` : d.current ? ` — version ${d.current.versionNo}` : ''}
      </h3>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Modality" required>
          {(p) => (
            <Select
              {...p}
              disabled={signed}
              value={c.modality}
              onChange={(e) => set({ modality: e.target.value as TreatmentPlanContent['modality'] })}
            >
              {MODALITIES.map((m) => (
                <option key={m} value={m}>
                  {MODALITY_LABELS[m]}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Session frequency" required>
          {(p) => (
            <Input
              {...p}
              disabled={signed}
              maxLength={100}
              value={c.sessionFrequency}
              onChange={(e) => set({ sessionFrequency: e.target.value })}
            />
          )}
        </Field>
        <Field label="Planned sessions">
          {(p) => (
            <Input
              {...p}
              disabled={signed}
              inputMode="numeric"
              value={c.sessionCount ?? ''}
              onChange={(e) => set({ sessionCount: e.target.value === '' ? undefined : Number(e.target.value) })}
            />
          )}
        </Field>
      </div>
      <TextList label="Problem" items={c.problems} disabled={signed} onChange={(v) => set({ problems: v })} />
      <TextList label="Goal" items={c.goals} disabled={signed} onChange={(v) => set({ goals: v })} />
      <Field label="Interventions" required>
        {(p) => (
          <Textarea
            {...p}
            rows={2}
            disabled={signed}
            maxLength={2000}
            value={c.interventions}
            onChange={(e) => set({ interventions: e.target.value })}
          />
        )}
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Homework approach">
          {(p) => (
            <Textarea
              {...p}
              rows={2}
              disabled={signed}
              maxLength={1000}
              value={c.homeworkApproach ?? ''}
              onChange={(e) => set({ homeworkApproach: e.target.value || undefined })}
            />
          )}
        </Field>
        <Field label="Behavioural recommendations">
          {(p) => (
            <Textarea
              {...p}
              rows={2}
              disabled={signed}
              maxLength={2000}
              value={c.recommendations ?? ''}
              onChange={(e) => set({ recommendations: e.target.value || undefined })}
            />
          )}
        </Field>
        <Field label="Risk plan">
          {(p) => (
            <Textarea
              {...p}
              rows={2}
              disabled={signed}
              maxLength={2000}
              value={c.riskPlan ?? ''}
              onChange={(e) => set({ riskPlan: e.target.value || undefined })}
            />
          )}
        </Field>
        <Field label="Review date">
          {(p) => (
            <DateField
              {...p}
              disabled={signed}
              value={c.reviewDate ?? ''}
              onChange={(e) => set({ reviewDate: e.target.value || undefined })}
            />
          )}
        </Field>
      </div>
      <fieldset className="space-y-1">
        <legend className="text-sm font-medium text-gray-900">Referrals</legend>
        {c.referrals.map((r, i) => (
          <div key={i} className="grid gap-2 sm:grid-cols-[12rem_1fr_auto]">
            <Select
              aria-label={`Referral ${i + 1}: to`}
              disabled={signed}
              value={r.to}
              onChange={(e) =>
                set({
                  referrals: c.referrals.map((x, j) => (j === i ? { ...x, to: e.target.value as typeof r.to } : x)),
                })
              }
            >
              {REFERRAL_TARGETS.map((t) => (
                <option key={t} value={t}>
                  {human(t)}
                </option>
              ))}
            </Select>
            <Input
              aria-label={`Referral ${i + 1}: reason`}
              disabled={signed}
              maxLength={300}
              value={r.reason}
              onChange={(e) =>
                set({ referrals: c.referrals.map((x, j) => (j === i ? { ...x, reason: e.target.value } : x)) })
              }
            />
            <Button
              size="sm"
              variant="ghost"
              disabled={signed}
              onClick={() => set({ referrals: c.referrals.filter((_, j) => j !== i) })}
            >
              Remove referral {i + 1}
            </Button>
          </div>
        ))}
        {!signed && (
          <Button
            size="sm"
            variant="secondary"
            onClick={() => set({ referrals: [...c.referrals, { to: 'PSYCHIATRY', reason: '' }] })}
          >
            Add referral
          </Button>
        )}
      </fieldset>
      {dirty && local.length > 0 && (
        <ul className="list-disc pl-5 text-sm text-red-800">
          {local.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
      {!signed && (
        <div className="flex flex-wrap items-end gap-2">
          <Button variant="secondary" onClick={save} loading={busy} disabled={!dirty || local.length > 0}>
            Save therapy plan draft
          </Button>
          {d.draft && d.draft.versionNo > 1 && (
            <Field
              label="Why the plan changed"
              help="Required for a new version (at least 10 characters)"
              className="min-w-[16rem] flex-1"
            >
              {(p) => <Input {...p} value={reason} maxLength={1000} onChange={(e) => setReason(e.target.value)} />}
            </Field>
          )}
          <Button
            onClick={publish}
            loading={busy}
            disabled={
              !d.draft || dirty || d.problems.length > 0 || (d.draft.versionNo > 1 && reason.trim().length < 10)
            }
          >
            Publish therapy plan for {patientName}
          </Button>
        </div>
      )}
      {msg && (
        <p
          role={msg.kind === 'error' ? 'alert' : 'status'}
          className={`text-sm ${msg.kind === 'error' ? 'text-red-700' : 'text-teal-800'}`}
        >
          {msg.text}
        </p>
      )}
      {versionNos.length > 1 && (
        <div className="space-y-1 text-sm">
          <p className="font-medium text-gray-900">Plan versions</p>
          {versionNos.slice(1).map((n) => (
            <Button
              key={n}
              size="sm"
              variant="ghost"
              aria-expanded={open === n}
              onClick={() => setOpen(open === n ? null : n)}
            >
              Changes in therapy plan version {n}
            </Button>
          ))}
          {open !== null && (
            <ul className="list-disc pl-5">
              {(diff.data?.data.changes ?? []).map((ch) => (
                <li key={ch.path}>
                  {human(ch.path.replace(/([A-Z])/g, '_$1'))}: {ch.kind}
                  {ch.kind === 'changed' && typeof ch.before !== 'object'
                    ? ` (${String(ch.before)} → ${String(ch.after)})`
                    : ''}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
