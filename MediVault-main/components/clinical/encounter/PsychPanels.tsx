import * as React from 'react';
import { bandLabel, scoreInstrument } from '@medivault/clinical-core/instruments';
import { riskTriggers, SAFETY_SECTIONS, type SafetyPlanContent } from '@medivault/clinical-core/psych';
import { Button } from '../../ui/button';
import { Field, Input, Select, Textarea } from '../../ui/field';
import { useApiQuery, usePatientQuery } from '../../../lib/api/query';
import { apiSend, type Output } from '../../../lib/api/typed';
import { errorCode, errorMessage, idempotencyKey } from '../../../utils/api';
import { formatDateDMY } from '../../../utils/helpers';
import { Trend } from './PhysioSummary';

// Psychology panels for the encounter screen (brief §7.4): the instrument administration
// panel (responses by item number from the official form — no item wording; live score from
// the same scorer the server uses), the deterministic risk banner, the safety plan (Stanley-
// Brown structure) with "reviewed unchanged", the author-only process notes and the
// outcomes card with reliable change.

type Administrations = Output<'/v1/psych/encounters/{encounterId}/administrations', 'get'>['data'];
type Instrument = Output<'/v1/psych/instruments', 'get'>['data'][number];
type Msg = { kind: 'ok' | 'error'; text: string } | null;
const Notice = ({ m }: { m: Msg }) =>
  m && (
    <p
      role={m.kind === 'error' ? 'alert' : 'status'}
      className={`text-sm ${m.kind === 'error' ? 'text-red-700' : 'text-teal-800'}`}
    >
      {m.text}
    </p>
  );

export function useAdministrations(encounterId: string) {
  return useApiQuery('/v1/psych/encounters/{encounterId}/administrations', { path: { encounterId } });
}

/** Red banner while the encounter has a risk trigger (PHQ-9 item 9, EPDS item 10 or a disclosure). */
export function PsychRiskBanner({ encounterId, values }: { encounterId: string; values: Record<string, unknown> }) {
  const q = useAdministrations(encounterId);
  const given = (q.data?.data.administrations ?? []).filter((a) => !a.voided);
  const triggers = riskTriggers(values, given);
  if (!triggers.length) return null;
  return (
    <section
      aria-labelledby="risk-banner"
      role="alert"
      className="rounded-xl border-2 border-red-700 bg-red-50 px-3 py-2 text-sm text-red-900"
    >
      <h2 id="risk-banner" className="font-semibold">
        Risk identified in this session
      </h2>
      <ul className="list-disc pl-5">
        {triggers.map((t) => (
          <li key={t.detail}>{t.detail}</li>
        ))}
      </ul>
      <p>
        Complete the risk assessment and disposition, and create or review the safety plan before signing. Tele-MANAS
        14416 is on the client’s session summary.
      </p>
    </section>
  );
}

function ItemsForm({
  inst,
  onDone,
  encounterId,
}: {
  inst: Instrument;
  encounterId: string;
  onDone: (d: Administrations) => void;
}) {
  const s = inst.scoring;
  const [items, setItems] = React.useState<string[]>(() => Array.from({ length: s?.itemCount ?? 0 }, () => ''));
  const [subs, setSubs] = React.useState<Record<string, string>>({});
  const [notes, setNotes] = React.useState('');
  const [msg, setMsg] = React.useState<Msg>(null);
  const [busy, setBusy] = React.useState(false);
  const [key] = React.useState(idempotencyKey);
  if (!s) return null;
  const nums = items.map((x) => (x.trim() === '' ? NaN : Number(x)));
  const subNums = Object.fromEntries((s.subscales ?? []).map((k) => [k, subs[k]?.trim() ? Number(subs[k]) : NaN]));
  const preview =
    s.mode === 'ITEMS'
      ? nums.every((n) => Number.isFinite(n))
        ? scoreInstrument(inst.id, { mode: 'ITEMS', items: nums })
        : null
      : Object.values(subNums).every((n) => Number.isFinite(n))
        ? scoreInstrument(inst.id, { mode: 'SUBSCALES', subscales: subNums })
        : null;
  async function submit() {
    setBusy(true);
    setMsg(null);
    try {
      const body =
        s?.mode === 'ITEMS'
          ? {
              mode: 'ITEMS' as const,
              instrumentId: inst.id,
              items: nums,
              ...(notes.trim() && { clinicianNotes: notes.trim() }),
            }
          : {
              mode: 'SUBSCALES' as const,
              instrumentId: inst.id,
              subscales: subNums,
              ...(notes.trim() && { clinicianNotes: notes.trim() }),
            };
      const res = await apiSend(
        'post',
        '/v1/psych/encounters/{encounterId}/administrations',
        { path: { encounterId }, body },
        { headers: { 'Idempotency-Key': key } },
      );
      onDone(res.data);
    } catch (err) {
      setMsg({ kind: 'error', text: errorMessage(err) || 'The responses could not be saved' });
    } finally {
      setBusy(false);
    }
  }
  return (
    <fieldset className="space-y-2 rounded-xl border border-gray-300 p-3">
      <legend className="px-1 text-sm font-semibold text-gray-900">
        {inst.name} — {s.mode === 'ITEMS' ? `responses (${s.itemMin}–${s.itemMax})` : 'subscale sums'}
      </legend>
      <p className="text-xs text-gray-700">
        Administer from the official form{inst.citation ? ` (${inst.citation})` : ''}; item wording is not stored here.
        Enter each response by item number.
      </p>
      {s.mode === 'ITEMS' ? (
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
          {items.map((v, i) => (
            <Field key={i} label={`Item ${i + 1}${s.riskItem === i + 1 ? ' (risk item)' : ''}`}>
              {(p) => (
                <Input
                  {...p}
                  inputMode="numeric"
                  value={v}
                  onChange={(e) => setItems((cur) => cur.map((x, j) => (j === i ? e.target.value : x)))}
                />
              )}
            </Field>
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-3 gap-2">
          {(s.subscales ?? []).map((k) => (
            <Field key={k} label={`${k.charAt(0).toUpperCase() + k.slice(1)} sum (0–21)`}>
              {(p) => (
                <Input
                  {...p}
                  inputMode="numeric"
                  value={subs[k] ?? ''}
                  onChange={(e) => setSubs((cur) => ({ ...cur, [k]: e.target.value }))}
                />
              )}
            </Field>
          ))}
        </div>
      )}
      <Field label="Clinician notes (optional)">
        {(p) => <Input {...p} maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} />}
      </Field>
      {preview && (
        <p role="status" className={`text-sm ${preview.ok ? 'text-gray-900' : 'text-red-700'}`}>
          {preview.ok
            ? `Score ${preview.value.raw} · ${
                preview.value.subscaleBands
                  ? Object.entries(preview.value.subscaleBands)
                      .map(([k, b]) => `${k} ${b.replace(/_/g, ' ')}`)
                      .join(', ')
                  : bandLabel(preview.value.band)
              }${preview.value.riskEscalation ? ' · RISK ITEM POSITIVE' : ''}`
            : preview.reason}
        </p>
      )}
      <Button onClick={submit} loading={busy} disabled={!preview?.ok}>
        Save {inst.name}
      </Button>
      <Notice m={msg} />
    </fieldset>
  );
}

function ExternalForm({
  inst,
  encounterId,
  onDone,
}: {
  inst: Instrument;
  encounterId: string;
  onDone: (d: Administrations) => void;
}) {
  const [raw, setRaw] = React.useState('');
  const [pct, setPct] = React.useState('');
  const [interp, setInterp] = React.useState('');
  const [msg, setMsg] = React.useState<Msg>(null);
  const [busy, setBusy] = React.useState(false);
  const [key] = React.useState(idempotencyKey);
  async function submit() {
    setBusy(true);
    setMsg(null);
    try {
      const res = await apiSend(
        'post',
        '/v1/psych/encounters/{encounterId}/administrations',
        {
          path: { encounterId },
          body: {
            mode: 'EXTERNAL',
            instrumentId: inst.id,
            ...(raw.trim() && { rawScore: Number(raw) }),
            ...(pct.trim() && { percentile: Number(pct) }),
            interpretation: interp.trim(),
          },
        },
        { headers: { 'Idempotency-Key': key } },
      );
      onDone(res.data);
    } catch (err) {
      setMsg({ kind: 'error', text: errorMessage(err) || 'The result could not be saved' });
    } finally {
      setBusy(false);
    }
  }
  return (
    <fieldset className="space-y-2 rounded-xl border border-gray-300 p-3">
      <legend className="px-1 text-sm font-semibold text-gray-900">{inst.name} — external result</legend>
      <p className="text-xs text-gray-700">
        {inst.licenceStatus === 'FREE'
          ? 'Not scored in MediVault.'
          : `Licence required (${inst.licenceStatus.toLowerCase().replace(/_/g, ' ')}).`}{' '}
        Record the numbers from the external report only — no item content.
      </p>
      <div className="grid gap-2 sm:grid-cols-2">
        <Field label="Raw score">
          {(p) => <Input {...p} inputMode="decimal" value={raw} onChange={(e) => setRaw(e.target.value)} />}
        </Field>
        <Field label="Percentile">
          {(p) => <Input {...p} inputMode="decimal" value={pct} onChange={(e) => setPct(e.target.value)} />}
        </Field>
      </div>
      <Field label="Interpretation (from the report)" required>
        {(p) => (
          <Textarea {...p} rows={2} maxLength={1000} value={interp} onChange={(e) => setInterp(e.target.value)} />
        )}
      </Field>
      <Button onClick={submit} loading={busy} disabled={interp.trim().length < 3}>
        Save external result
      </Button>
      <Notice m={msg} />
    </fieldset>
  );
}

export function InstrumentPanel({ encounterId, signed }: { encounterId: string; signed: boolean }) {
  const reg = useApiQuery('/v1/psych/instruments', { query: { workspace: 'PSYCHOLOGY' } });
  const q = useAdministrations(encounterId);
  const [chosen, setChosen] = React.useState('');
  const [voidReason, setVoidReason] = React.useState<Record<string, string>>({});
  const [msg, setMsg] = React.useState<Msg>(null);
  const list = reg.data?.data ?? [];
  const inst = list.find((i) => i.id === chosen);
  const done = (d: Administrations) => {
    void q.refetch();
    setChosen('');
    const last = d.administrations.at(-1);
    setMsg({
      kind: 'ok',
      text: last ? `${last.instrumentName} saved${last.riskEscalation ? ' — risk item positive' : ''}` : 'Saved',
    });
  };
  async function voidIt(id: string) {
    try {
      await apiSend('post', '/v1/psych/encounters/{encounterId}/administrations/{id}/void', {
        path: { encounterId, id },
        body: { reason: (voidReason[id] ?? '').trim() },
      });
      await q.refetch();
    } catch (err) {
      setMsg({ kind: 'error', text: errorMessage(err) || 'Could not void' });
    }
  }
  const rows = q.data?.data.administrations ?? [];
  return (
    <section aria-labelledby="instruments" className="space-y-3 rounded-2xl border border-gray-200 bg-white p-4">
      <h3 id="instruments" className="text-base font-semibold text-gray-900">
        Psychometric measures
      </h3>
      {rows.length > 0 && (
        <ul className="space-y-2 text-sm">
          {rows.map((a) => (
            <li
              key={a.id}
              className={`rounded-lg border p-2 ${a.voided ? 'border-gray-200 text-gray-600 line-through' : a.riskEscalation ? 'border-red-700' : 'border-gray-200'}`}
            >
              <span className="font-medium">{a.instrumentName}</span> · {formatDateDMY(a.testDate)}
              {a.ageAtTest ? ` · age ${a.ageAtTest}` : ''} ·{' '}
              {a.mode === 'EXTERNAL' ? 'external result' : 'administered here'} ·{' '}
              {a.rawScore !== null ? `score ${a.rawScore}` : 'no score'}
              {Object.keys(a.derivedScores).length
                ? ` (${Object.entries(a.derivedScores)
                    .map(([k, v]) => `${k} ${v}`)
                    .join(', ')})`
                : ''}
              {' · '}
              {a.interpretation ?? bandLabel(a.severityBand)}
              {a.riskEscalation && !a.voided && <strong className="text-red-800"> · risk item positive</strong>}
              {a.voided && ` (voided: ${a.voidReason})`}
              {!a.voided && !signed && (
                <span className="mt-1 flex flex-wrap items-end gap-2">
                  <Input
                    aria-label={`Reason to void ${a.instrumentName}`}
                    className="max-w-xs"
                    placeholder="Reason (entered in error …)"
                    value={voidReason[a.id] ?? ''}
                    onChange={(e) => setVoidReason((cur) => ({ ...cur, [a.id]: e.target.value }))}
                  />
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={(voidReason[a.id] ?? '').trim().length < 5}
                    onClick={() => void voidIt(a.id)}
                  >
                    Void {a.instrumentName}
                  </Button>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {!signed && (
        <>
          <Field label="Administer or record an instrument">
            {(p) => (
              <Select {...p} value={chosen} onChange={(e) => setChosen(e.target.value)}>
                <option value="">Choose…</option>
                {list.map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.name}
                    {i.renderable && i.scoring
                      ? ''
                      : i.renderable
                        ? ' (external result)'
                        : ' (licence required — external result)'}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          {inst &&
            (inst.renderable && inst.scoring ? (
              <ItemsForm key={inst.id} inst={inst} encounterId={encounterId} onDone={done} />
            ) : (
              <ExternalForm key={inst.id} inst={inst} encounterId={encounterId} onDone={done} />
            ))}
        </>
      )}
      <Notice m={msg} />
    </section>
  );
}

// ── safety plan ──────────────────────────────────────────────────────────────

const EMPTY_SAFETY: SafetyPlanContent = {
  warningSigns: [],
  copingStrategies: [],
  distractions: [],
  supportContacts: [],
  professionals: [],
  meansSafety: [],
};

export function SafetyPlanEditor({ encounterId, signed }: { encounterId: string; signed: boolean }) {
  const q = useApiQuery(
    '/v1/psych/encounters/{encounterId}/safety-plan',
    { path: { encounterId } },
    { refetchOnMount: 'always', staleTime: 0 },
  );
  const [content, setContent] = React.useState<SafetyPlanContent | null>(null);
  const [reason, setReason] = React.useState('');
  const [msg, setMsg] = React.useState<Msg>(null);
  const [busy, setBusy] = React.useState(false);
  const [publishKey, setPublishKey] = React.useState(idempotencyKey);
  const d = q.data?.data;
  if (!d) return <p className="text-sm text-gray-700">Loading the safety plan…</p>;
  const c = content ?? ((d.draft?.content ?? d.current?.content ?? EMPTY_SAFETY) as SafetyPlanContent);
  const dirty = content !== null;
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
      await apiSend('put', '/v1/psych/encounters/{encounterId}/safety-plan', {
        path: { encounterId },
        body: { ...(d.draft && { version: d.draft.version }), content: c } as never,
      });
      setContent(null);
      await q.refetch();
      setMsg({ kind: 'ok', text: 'Draft saved' });
    });
  const publish = () =>
    run(async () => {
      if (!d.draft) throw new Error('Save the draft first');
      await apiSend(
        'post',
        '/v1/psych/encounters/{encounterId}/safety-plan/publish',
        {
          path: { encounterId },
          body: { version: d.draft.version, ...(d.draft.versionNo > 1 && { reasonForChange: reason.trim() }) },
        },
        { headers: { 'Idempotency-Key': publishKey } },
      );
      setReason('');
      setPublishKey(idempotencyKey());
      await q.refetch();
      setMsg({ kind: 'ok', text: 'Safety plan published — the client can see it' });
    });
  const review = () =>
    run(async () => {
      await apiSend('post', '/v1/psych/encounters/{encounterId}/safety-plan/review', { path: { encounterId } });
      await q.refetch();
      setMsg({ kind: 'ok', text: 'Recorded: safety plan reviewed in this session' });
    });
  const setList = (k: keyof SafetyPlanContent, v: unknown[]) => setContent({ ...c, [k]: v });
  return (
    <section aria-labelledby="safety-plan" className="space-y-3 rounded-2xl border border-gray-200 bg-white p-4">
      <h3 id="safety-plan" className="text-base font-semibold text-gray-900">
        Safety plan{d.current ? ` — version ${d.current.versionNo}` : ''}
        {d.reviewedHere ? ' (made or reviewed in this session)' : ''}
      </h3>
      {SAFETY_SECTIONS.map(([k, label]) => {
        const list = c[k] as unknown[];
        const contact = k === 'supportContacts' || k === 'professionals';
        return (
          <fieldset key={k} className="space-y-1">
            <legend className="text-sm font-medium text-gray-900">{label}</legend>
            {list.map((x, i) =>
              contact ? (
                <div key={i} className="grid gap-2 sm:grid-cols-[1fr_12rem_auto]">
                  <Input
                    aria-label={`${label} ${i + 1}: name`}
                    disabled={signed}
                    value={(x as { name: string }).name}
                    onChange={(e) =>
                      setList(
                        k,
                        list.map((y, j) => (j === i ? { ...(y as object), name: e.target.value } : y)),
                      )
                    }
                  />
                  <Input
                    aria-label={`${label} ${i + 1}: phone`}
                    disabled={signed}
                    value={(x as { phone?: string }).phone ?? ''}
                    onChange={(e) =>
                      setList(
                        k,
                        list.map((y, j) => (j === i ? { ...(y as object), phone: e.target.value || undefined } : y)),
                      )
                    }
                  />
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={signed}
                    onClick={() =>
                      setList(
                        k,
                        list.filter((_, j) => j !== i),
                      )
                    }
                  >
                    Remove {label.toLowerCase()} {i + 1}
                  </Button>
                </div>
              ) : (
                <div key={i} className="flex gap-2">
                  <Input
                    aria-label={`${label} ${i + 1}`}
                    disabled={signed}
                    value={x as string}
                    onChange={(e) =>
                      setList(
                        k,
                        list.map((y, j) => (j === i ? e.target.value : y)),
                      )
                    }
                  />
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={signed}
                    onClick={() =>
                      setList(
                        k,
                        list.filter((_, j) => j !== i),
                      )
                    }
                  >
                    Remove {label.toLowerCase()} {i + 1}
                  </Button>
                </div>
              ),
            )}
            {!signed && (
              <Button
                size="sm"
                variant="secondary"
                disabled={list.length >= 10}
                onClick={() => setList(k, [...list, contact ? { name: '' } : ''])}
              >
                Add to “{label}”
              </Button>
            )}
          </fieldset>
        );
      })}
      <p className="text-sm text-gray-800">Crisis line on the client’s copy: Tele-MANAS 14416 (free, 24 hours).</p>
      {d.problems.length > 0 && !dirty && (
        <ul className="list-disc pl-5 text-sm text-red-800">
          {d.problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
      {!signed && (
        <div className="flex flex-wrap items-end gap-2">
          <Button variant="secondary" onClick={save} loading={busy} disabled={!dirty}>
            Save safety plan draft
          </Button>
          {d.draft && d.draft.versionNo > 1 && (
            <Field label="Why the safety plan changed" className="min-w-[16rem] flex-1">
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
            Publish safety plan
          </Button>
          {d.current && !d.draft && !d.reviewedHere && (
            <Button variant="secondary" onClick={review} loading={busy}>
              Reviewed with the client — unchanged
            </Button>
          )}
        </div>
      )}
      <Notice m={msg} />
    </section>
  );
}

// ── process notes ────────────────────────────────────────────────────────────

export function ProcessNotesPanel({ encounterId }: { encounterId: string }) {
  const q = useApiQuery('/v1/psych/encounters/{encounterId}/process-note', { path: { encounterId } }, { retry: false });
  const [text, setText] = React.useState<string | null>(null);
  const [msg, setMsg] = React.useState<Msg>(null);
  const [busy, setBusy] = React.useState(false);
  if (q.isError)
    return (
      <section aria-labelledby="process-notes" className="rounded-2xl border border-gray-200 bg-white p-4 text-sm">
        <h3 id="process-notes" className="text-base font-semibold text-gray-900">
          Process notes
        </h3>
        <p className="text-gray-800">
          {errorCode(q.error) === 'NO_CONSENT' || errorCode(q.error) === 'CONSENT_REQUIRED'
            ? 'Process notes need the client’s separate consent for psychotherapy notes.'
            : errorMessage(q.error) || 'Process notes could not be loaded.'}
        </p>
      </section>
    );
  const d = q.data?.data;
  if (!d) return <p className="text-sm text-gray-700">Loading process notes…</p>;
  const value = text ?? d.text;
  async function save() {
    setBusy(true);
    setMsg(null);
    try {
      await apiSend('put', '/v1/psych/encounters/{encounterId}/process-note', {
        path: { encounterId },
        body: { ...(d?.version && { version: d.version }), text: value },
      });
      setText(null);
      await q.refetch();
      setMsg({ kind: 'ok', text: 'Process notes saved (encrypted)' });
    } catch (err) {
      setMsg({ kind: 'error', text: errorMessage(err) || 'Could not save' });
    } finally {
      setBusy(false);
    }
  }
  return (
    <section
      aria-labelledby="process-notes"
      className="space-y-2 rounded-2xl border-2 border-indigo-300 bg-indigo-50 p-4"
    >
      <h3 id="process-notes" className="text-base font-semibold text-gray-900">
        Process notes — visible only to you
      </h3>
      <p className="text-xs text-gray-800">
        Kept apart from the record: not in the signed session, the timeline, documents, exports, AI or the client’s
        portal. A supervisor sees them only if you grant supervision.
      </p>
      <Field label="Process notes">
        {(p) => (
          <Textarea
            {...p}
            rows={5}
            maxLength={20_000}
            disabled={d.locked}
            value={value}
            onChange={(e) => setText(e.target.value)}
          />
        )}
      </Field>
      {d.locked ? (
        <p className="text-sm text-gray-800">Locked — the session is signed.</p>
      ) : (
        <Button variant="secondary" onClick={save} loading={busy} disabled={text === null}>
          Save process notes
        </Button>
      )}
      <Notice m={msg} />
    </section>
  );
}

// ── outcomes card ────────────────────────────────────────────────────────────

export function PsychSummaryCard({ patientId }: { patientId: string }) {
  const q = usePatientQuery(patientId, '/v1/psych/patients/{patientId}/summary', { path: { patientId } });
  const s = q.data?.data;
  if (!s) return null;
  return (
    <section
      aria-labelledby="psych-summary"
      className="space-y-2 rounded-2xl border border-gray-200 bg-white p-4 text-sm"
    >
      <h2 id="psych-summary" className="text-base font-semibold text-gray-900">
        Therapy progress
      </h2>
      <p>
        {s.sessions} signed session{s.sessions === 1 ? '' : 's'}
        {s.treatmentPlan ? ` · plan version ${s.treatmentPlan.versionNo}` : ' · no plan yet'}
        {s.safetyPlan ? ` · safety plan v${s.safetyPlan.versionNo}` : ''}
      </p>
      {s.dropoutRisk && (
        <p className="rounded-lg bg-amber-50 px-2 py-1 font-medium text-amber-900">
          Dropout risk: the planned session was missed
        </p>
      )}
      {s.lastDisposition && <p>Last risk disposition: {s.lastDisposition.toLowerCase().replace(/_/g, ' ')}</p>}
      {s.outcomes.map((o) => {
        const pts = o.points.filter((p) => p.raw !== null).map((p) => ({ at: p.date, value: p.raw as number }));
        const last = o.points.at(-1);
        return (
          <div key={o.instrumentId}>
            <p>
              <span className="font-medium">{o.name}: </span>
              {pts.map((p) => p.value).join(' → ') || '—'}
              {last?.band ? ` (${bandLabel(last.band).toLowerCase()})` : ''}
              {o.reliableChange
                ? ` · ${o.reliableChange.direction === 'no_reliable_change' ? 'no reliable change' : `reliably ${o.reliableChange.direction}`} (RCI ${o.reliableChange.rci})`
                : ''}
            </p>
            <Trend points={pts} label={`${o.name} trend ${pts.map((p) => p.value).join(' to ')}`} />
          </div>
        );
      })}
      <p>
        <span className="font-medium">Next session: </span>
        {s.nextFollowUp ? formatDateDMY(s.nextFollowUp) : 'not planned'}
      </p>
    </section>
  );
}
