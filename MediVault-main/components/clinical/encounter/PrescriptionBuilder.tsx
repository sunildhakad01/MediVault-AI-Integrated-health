import * as React from 'react';
import { Button } from '../../ui/button';
import { Field, Input, Select, Textarea } from '../../ui/field';
import { SegmentedControl, ToggleChip } from '../../ui/choice';
import { applicationSiteLabel, siteProblem, type ApplicationSite } from '@medivault/clinical-core/derm';
import { DERM_MAP } from '@medivault/clinical-core/diagrams';
import { useApiQuery } from '../../../lib/api/query';
import { apiSend } from '../../../lib/api/typed';
import { errorCode, errorMessage, idempotencyKey } from '../../../utils/api';
import type { RxCheck, RxDraft, RxFinding } from './types';

// Structured prescription for an encounter (brief §7.0.9): items → safety check (five gates)
// → a stated reason for each hard stop / major finding (≥ 15 characters; allergy overrides
// also re-authenticate) → issue. Blocked findings cannot be overridden. In a dermatology
// encounter (§7.2) each item is topical or systemic; a topical names where it is applied
// (body-map regions with their side) and may carry a taper.

interface Row {
  drugText: string;
  strength: string;
  form: string;
  dose: string;
  doseUnit: string;
  timesPerDay: string;
  durationDays: string;
  timing: string;
  instructions: string;
  prn: boolean;
  category: '' | 'TOPICAL' | 'SYSTEMIC';
  route: string;
  sites: ApplicationSite[];
  taper: string;
  indication: string;
}
const EMPTY: Row = {
  drugText: '',
  strength: '',
  form: '',
  dose: '',
  doseUnit: 'mg',
  timesPerDay: '',
  durationDays: '',
  timing: '',
  instructions: '',
  prn: false,
  category: '',
  route: '',
  sites: [],
  taper: '',
  indication: '',
};

const toRow = (it: RxDraft['items'][number]): Row => ({
  drugText: it.drugText,
  strength: it.strength ?? '',
  form: it.form ?? '',
  dose: it.dose === undefined ? '' : String(it.dose),
  doseUnit: it.doseUnit ?? '',
  timesPerDay: it.timesPerDay === undefined ? '' : String(it.timesPerDay),
  durationDays: it.durationDays === undefined ? '' : String(it.durationDays),
  timing: it.timing ?? '',
  instructions: it.instructions ?? '',
  prn: it.prn,
  category: it.category ?? '',
  route: it.route ?? '',
  sites: (it.applicationSites ?? []) as ApplicationSite[],
  taper: it.taper ?? '',
  indication: it.indication ?? '',
});
const num = (s: string) => (s.trim() === '' ? undefined : Number(s));
const toItem = (r: Row) =>
  Object.fromEntries(
    Object.entries({
      drugText: r.drugText.trim(),
      strength: r.strength.trim() || undefined,
      form: r.form.trim() || undefined,
      dose: num(r.dose),
      doseUnit: r.dose.trim() ? r.doseUnit.trim() || undefined : undefined,
      timesPerDay: num(r.timesPerDay),
      durationDays: num(r.durationDays),
      timing: r.timing.trim() || undefined,
      instructions: r.instructions.trim() || undefined,
      prn: r.prn,
      category: r.category || undefined,
      route: r.route.trim() || undefined,
      applicationSites: r.category === 'TOPICAL' && r.sites.length ? r.sites : undefined,
      taper: r.taper.trim() || undefined,
      indication: r.indication.trim() || undefined,
    }).filter(([, v]) => v !== undefined),
  );

/** Where a topical is applied: body-map regions, each with its side when the region is paired. */
function SitePicker({
  index,
  sites,
  onChange,
}: {
  index: number;
  sites: ApplicationSite[];
  onChange: (s: ApplicationSite[]) => void;
}) {
  const [region, setRegion] = React.useState('');
  const [side, setSide] = React.useState('');
  const paired = DERM_MAP.regions.find((r) => r.id === region)?.paired ?? false;
  const candidate: ApplicationSite = { region, ...(paired && side && { side: side as ApplicationSite['side'] }) };
  const problem = region ? siteProblem(candidate) : null;
  return (
    <fieldset className="space-y-2 sm:col-span-4">
      <legend className="text-sm font-medium text-gray-900">
        Where to apply (body-map regions)
        <span className="text-red-700" aria-hidden="true">
          {' '}
          *
        </span>
      </legend>
      {sites.length > 0 && (
        <ul className="flex flex-wrap gap-2" aria-label={`Application sites, medicine ${index + 1}`}>
          {sites.map((s, j) => (
            <li key={`${s.region}-${s.side ?? ''}`}>
              <Button variant="secondary" size="sm" onClick={() => onChange(sites.filter((_, k) => k !== j))}>
                {applicationSiteLabel(s)} — remove
              </Button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-end gap-2">
        <Field label="Region">
          {(p) => (
            <Select {...p} value={region} onChange={(e) => setRegion(e.target.value)}>
              <option value="">Choose…</option>
              {DERM_MAP.regions.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.label}
                </option>
              ))}
            </Select>
          )}
        </Field>
        {paired && (
          <Field label="Side" required>
            {(p) => (
              <Select {...p} value={side} onChange={(e) => setSide(e.target.value)}>
                <option value="">Choose…</option>
                <option value="LEFT">Left</option>
                <option value="RIGHT">Right</option>
                <option value="BILATERAL">Both</option>
              </Select>
            )}
          </Field>
        )}
        <Button
          variant="secondary"
          size="sm"
          disabled={!region || !!problem}
          onClick={() => {
            if (!sites.some((s) => s.region === candidate.region && s.side === candidate.side))
              onChange([...sites, candidate]);
            setRegion('');
            setSide('');
          }}
        >
          Add site
        </Button>
      </div>
    </fieldset>
  );
}

const TONE: Record<RxFinding['severity'], string> = {
  blocked: 'border-red-700 bg-red-50 text-red-900',
  hard_stop: 'border-red-700 bg-red-50 text-red-900',
  major: 'border-amber-600 bg-amber-50 text-amber-900',
  moderate: 'border-yellow-500 bg-yellow-50 text-gray-900',
  minor: 'border-gray-300 bg-gray-50 text-gray-800',
};
const LABEL: Record<RxFinding['severity'], string> = {
  blocked: 'Cannot issue',
  hard_stop: 'Hard stop',
  major: 'Major',
  moderate: 'Advisory',
  minor: 'Information',
};

export function PrescriptionBuilder({
  encounterId,
  patientName,
  dermatology = false,
  title,
  saveEncounter,
}: {
  encounterId: string;
  patientName: string;
  dermatology?: boolean;
  /** Heading for a workspace's prescription (e.g. "Dental prescription"). */
  title?: string;
  /**
   * Saves the encounter's working copy first: the checks read facts recorded in it (weight,
   * isotretinoin facts) and issue snapshots its instructions, so both see what is on screen.
   */
  saveEncounter?: () => Promise<unknown>;
}) {
  const list = useApiQuery('/v1/prescriptions/encounter/{encounterId}', { path: { encounterId } });
  const [rows, setRows] = React.useState<Row[]>([{ ...EMPTY }]);
  const [draft, setDraft] = React.useState<RxDraft | null>(null);
  const [check, setCheck] = React.useState<RxCheck | null>(null);
  const [reasons, setReasons] = React.useState<Record<string, string>>({});
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [issueKey, setIssueKey] = React.useState(idempotencyKey);

  // Pick up an existing draft once, when a settled list arrives (not a cached copy from before
  // the draft was made — leaving the step and coming back must show it).
  const [initialised, setInitialised] = React.useState(false);
  const existing = list.data?.data.find((p) => p.status === 'DRAFT') ?? null;
  if (!initialised && list.data && !list.isFetching) {
    setInitialised(true);
    if (existing) {
      setDraft(existing);
      setRows(existing.items.map(toRow));
    }
  }
  const issued = (list.data?.data ?? []).filter((p) => p.status === 'ISSUED');

  const setRow = (i: number, patch: Partial<Row>) =>
    setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const items = rows.filter((r) => r.drugText.trim()).map(toItem);

  async function runCheck() {
    if (!items.length) return setError('Add at least one medicine');
    if (dermatology) {
      const named = rows.filter((r) => r.drugText.trim());
      const i = named.findIndex((r) => !r.category || (r.category === 'TOPICAL' && !r.sites.length));
      if (i >= 0)
        return setError(
          named[i]?.category
            ? `Medicine ${i + 1}: add where it is applied`
            : `Medicine ${i + 1}: choose topical or systemic`,
        );
    }
    setBusy(true);
    setError(null);
    try {
      await saveEncounter?.();
      const res = draft
        ? await apiSend('put', '/v1/prescriptions/{id}/draft', {
            path: { id: draft.id },
            body: { version: draft.version, items } as never,
          })
        : await apiSend('post', '/v1/prescriptions/drafts', { body: { encounterId, items } as never });
      setDraft(res.data.prescription);
      setCheck(res.data.check);
      setIssueKey(idempotencyKey());
      void list.refetch();
    } catch (err) {
      if (errorCode(err) === 'DRAFT_EXISTS') await list.refetch();
      setError(errorMessage(err) || 'The safety check could not run');
    } finally {
      setBusy(false);
    }
  }

  async function issue() {
    if (!draft) return;
    setBusy(true);
    setError(null);
    try {
      const overrides = Object.fromEntries(Object.entries(reasons).filter(([, v]) => v.trim()));
      await saveEncounter?.();
      await apiSend(
        'post',
        '/v1/prescriptions/{id}/issue',
        { path: { id: draft.id }, body: { version: draft.version, overrides } },
        { headers: { 'Idempotency-Key': issueKey } },
      );
      setDraft(null);
      setCheck(null);
      setReasons({});
      setRows([{ ...EMPTY }]);
      await list.refetch();
    } catch (err) {
      const details = (
        err as { response?: { data?: { error?: { details?: { all?: RxFinding[]; findings?: RxFinding[] } } } } }
      ).response?.data?.error?.details;
      if (details?.all) setCheck({ findings: details.all, interactionCoverage: 'LIMITED' });
      // No answer (network): keep the key, so a retry cannot issue twice.
      if ((err as { response?: unknown }).response) setIssueKey(idempotencyKey());
      setError(errorMessage(err) || 'The prescription could not be issued');
    } finally {
      setBusy(false);
    }
  }

  async function discard() {
    if (!draft) return;
    setBusy(true);
    try {
      await apiSend('post', '/v1/prescriptions/{id}/cancel', {
        path: { id: draft.id },
        body: { version: draft.version },
      });
      setDraft(null);
      setCheck(null);
      setRows([{ ...EMPTY }]);
      await list.refetch();
    } catch (err) {
      setError(errorMessage(err) || 'The draft could not be discarded');
    } finally {
      setBusy(false);
    }
  }

  const findings = check?.findings ?? [];
  const blocking = findings.filter((f) => f.severity === 'blocked');
  const needReason = findings.filter((f) => f.severity === 'hard_stop' || f.severity === 'major');
  const minor = findings.filter((f) => f.severity === 'minor');
  const ready = !!check && !blocking.length && needReason.every((f) => (reasons[f.id] ?? '').trim().length >= 15);

  return (
    <section aria-labelledby="rx-title" className="space-y-3 rounded-2xl border border-gray-200 bg-white p-4">
      <h3 id="rx-title" className="text-base font-semibold text-gray-900">
        {title ?? (dermatology ? 'Dermatology prescription' : 'Prescription')} for {patientName}
      </h3>
      {issued.length > 0 && (
        <ul className="space-y-1 text-sm text-gray-900">
          {issued.map((p) => (
            <li key={p.id}>
              Issued {p.id}: {p.items.map((it) => it.drugText).join(', ')}
              {p.overrides.length > 0 &&
                ` · ${p.overrides.length} safety override${p.overrides.length > 1 ? 's' : ''} recorded`}
            </li>
          ))}
        </ul>
      )}
      {rows.map((r, i) => (
        <fieldset key={i} className="grid gap-2 rounded-xl border border-gray-300 p-3 sm:grid-cols-4">
          <legend className="px-1 text-sm font-medium text-gray-900">Medicine {i + 1}</legend>
          {dermatology && (
            <SegmentedControl
              className="sm:col-span-4"
              label={`Medicine ${i + 1}: topical or systemic`}
              options={[
                { value: 'TOPICAL', label: 'Topical' },
                { value: 'SYSTEMIC', label: 'Systemic' },
              ]}
              value={r.category || null}
              onChange={(category) => setRow(i, { category })}
            />
          )}
          <Field label="Medicine (generic name)" required className="sm:col-span-2">
            {(p) => (
              <Input
                {...p}
                value={r.drugText}
                maxLength={200}
                onChange={(e) => setRow(i, { drugText: e.target.value })}
              />
            )}
          </Field>
          <Field label="Strength">
            {(p) => (
              <Input
                {...p}
                value={r.strength}
                maxLength={60}
                onChange={(e) => setRow(i, { strength: e.target.value })}
              />
            )}
          </Field>
          <Field label="Form">
            {(p) => (
              <Input {...p} value={r.form} maxLength={40} onChange={(e) => setRow(i, { form: e.target.value })} />
            )}
          </Field>
          <Field label="Dose">
            {(p) => (
              <Input {...p} inputMode="decimal" value={r.dose} onChange={(e) => setRow(i, { dose: e.target.value })} />
            )}
          </Field>
          <Field label="Dose unit" help="e.g. mg, ml, mg/kg">
            {(p) => (
              <Input
                {...p}
                value={r.doseUnit}
                maxLength={20}
                onChange={(e) => setRow(i, { doseUnit: e.target.value })}
              />
            )}
          </Field>
          <Field label="Times a day">
            {(p) => (
              <Input
                {...p}
                inputMode="numeric"
                value={r.timesPerDay}
                onChange={(e) => setRow(i, { timesPerDay: e.target.value })}
              />
            )}
          </Field>
          <Field label="Days">
            {(p) => (
              <Input
                {...p}
                inputMode="numeric"
                value={r.durationDays}
                onChange={(e) => setRow(i, { durationDays: e.target.value })}
              />
            )}
          </Field>
          <Field label="When" help="e.g. after food">
            {(p) => (
              <Input {...p} value={r.timing} maxLength={60} onChange={(e) => setRow(i, { timing: e.target.value })} />
            )}
          </Field>
          <Field label="Instructions" className="sm:col-span-2">
            {(p) => (
              <Input
                {...p}
                value={r.instructions}
                maxLength={500}
                onChange={(e) => setRow(i, { instructions: e.target.value })}
              />
            )}
          </Field>
          {dermatology && r.category === 'TOPICAL' && (
            <SitePicker index={i} sites={r.sites} onChange={(sites) => setRow(i, { sites })} />
          )}
          {dermatology && r.category === 'SYSTEMIC' && (
            <>
              <Field label="Route">
                {(p) => (
                  <Input {...p} value={r.route} maxLength={40} onChange={(e) => setRow(i, { route: e.target.value })} />
                )}
              </Field>
              <Field label="Indication" className="sm:col-span-2">
                {(p) => (
                  <Input
                    {...p}
                    value={r.indication}
                    maxLength={200}
                    onChange={(e) => setRow(i, { indication: e.target.value })}
                  />
                )}
              </Field>
            </>
          )}
          {dermatology && r.category && (
            <Field label="Taper" help="e.g. once daily in the second week" className="sm:col-span-2">
              {(p) => (
                <Input {...p} value={r.taper} maxLength={300} onChange={(e) => setRow(i, { taper: e.target.value })} />
              )}
            </Field>
          )}
          <div className="flex items-end gap-2">
            <ToggleChip pressed={r.prn} onPressedChange={(prn) => setRow(i, { prn })}>
              When needed
            </ToggleChip>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setRows((rs) => (rs.length > 1 ? rs.filter((_, j) => j !== i) : [{ ...EMPTY }]))}
            >
              Remove medicine {i + 1}
            </Button>
          </div>
        </fieldset>
      ))}
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" onClick={() => setRows((rs) => [...rs, { ...EMPTY }])} disabled={rows.length >= 30}>
          Add medicine
        </Button>
        <Button onClick={runCheck} loading={busy}>
          Check safety
        </Button>
        {draft && (
          <Button variant="ghost" onClick={discard} disabled={busy}>
            Discard draft
          </Button>
        )}
      </div>

      {check && (
        <div className="space-y-2" aria-live="polite">
          <p className="text-xs text-gray-700">
            Interaction screening limited — a licensed interaction database is not connected yet.
          </p>
          {findings.filter((f) => f.severity !== 'minor').length === 0 && (
            <p className="text-sm text-teal-800">No safety findings for these medicines.</p>
          )}
          {findings
            .filter((f) => f.severity !== 'minor')
            .map((f) => (
              <div
                key={f.id}
                role={f.severity === 'blocked' || f.severity === 'hard_stop' ? 'alert' : undefined}
                className={`rounded-xl border-2 p-3 ${TONE[f.severity]}`}
              >
                <p className="text-sm">
                  <strong>{LABEL[f.severity]}</strong> — {f.message}
                </p>
                {(f.severity === 'hard_stop' || f.severity === 'major') && (
                  <Field
                    label={`Reason for proceeding (${f.severity === 'hard_stop' ? 'recorded; you will confirm your identity' : 'recorded'})`}
                    help="At least 15 characters"
                  >
                    {(p) => (
                      <Textarea
                        {...p}
                        rows={2}
                        maxLength={1000}
                        value={reasons[f.id] ?? ''}
                        onChange={(e) => setReasons((rs) => ({ ...rs, [f.id]: e.target.value }))}
                      />
                    )}
                  </Field>
                )}
              </div>
            ))}
          {minor.length > 0 && (
            <details className="text-sm text-gray-800">
              <summary>More information ({minor.length})</summary>
              <ul className="list-disc pl-5">
                {minor.map((f) => (
                  <li key={f.id}>{f.message}</li>
                ))}
              </ul>
            </details>
          )}
          <Button onClick={issue} disabled={!ready} loading={busy}>
            Issue prescription for {patientName}
          </Button>
        </div>
      )}
      {error && (
        <p role="alert" className="text-sm text-red-700">
          {error}
        </p>
      )}
    </section>
  );
}
