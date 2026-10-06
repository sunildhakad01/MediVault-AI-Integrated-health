import * as React from 'react';
import { Button } from '../../ui/button';
import { Field, Textarea } from '../../ui/field';
import { useApiQuery } from '../../../lib/api/query';
import { apiSend } from '../../../lib/api/typed';
import { errorMessage, idempotencyKey } from '../../../utils/api';
import { formatDateDMY } from '../../../utils/helpers';
import type { EncounterView, VersionDetail } from './types';

// Sign-off (brief §7.0.4): what still blocks it, then a re-authenticated signature. A signed
// encounter is amended by signing the edited working copy as a new version with a reason.

export function SignPanel({
  encounter,
  missing,
  labels,
  saveDraft,
  onSigned,
}: {
  encounter: EncounterView;
  missing: string[];
  labels: Record<string, string>;
  /** Saves the working copy now and returns the encounter's new version. */
  saveDraft: () => Promise<number>;
  onSigned: () => void;
}) {
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [reason, setReason] = React.useState('');
  const [key, setKey] = React.useState(idempotencyKey);
  const signed = encounter.status === 'SIGNED';
  const cf = encounter.carryForward;
  const blockers = [
    ...missing.map((id) => `${labels[id] ?? id} is required`),
    ...(cf.allergyReview ? [] : ['Allergies have not been confirmed in this encounter']),
    ...(cf.medicationsReviewedAt ? [] : ['Current medicines have not been confirmed in this encounter']),
  ];

  async function sign() {
    setBusy(true);
    setError(null);
    try {
      const version = await saveDraft();
      if (signed)
        await apiSend(
          'post',
          '/v1/encounters/{id}/amend',
          { path: { id: encounter.id }, body: { version, reason: reason.trim() } },
          { headers: { 'Idempotency-Key': key } },
        );
      else
        await apiSend(
          'post',
          '/v1/encounters/{id}/sign',
          { path: { id: encounter.id }, body: { version } },
          { headers: { 'Idempotency-Key': key } },
        );
      setReason('');
      setKey(idempotencyKey());
      onSigned();
    } catch (err) {
      // No answer (network): keep the key, so a retry cannot sign twice. An answer: new attempt.
      if ((err as { response?: unknown }).response) setKey(idempotencyKey());
      const d = (err as { response?: { data?: { error?: { details?: { fields?: unknown; codes?: string[] } } } } })
        .response?.data?.error?.details;
      const extra = Array.isArray(d?.fields)
        ? `: ${(d.fields as string[]).map((f) => labels[f] ?? f).join(', ')}`
        : d?.codes
          ? `: ${d.codes.join(', ')}`
          : '';
      setError(`${errorMessage(err) || 'Signing failed'}${extra}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="sign-title" className="space-y-3 rounded-2xl border border-gray-200 bg-white p-4">
      <h3 id="sign-title" className="text-base font-semibold text-gray-900">
        {signed ? `Signed — version ${encounter.signedVersionNo}` : 'Sign the encounter'}
      </h3>
      {signed && encounter.signedAt ? (
        <p className="text-sm text-gray-800">
          Signed on {formatDateDMY(String(encounter.signedAt))}. The summary PDF appears in the patient&apos;s
          documents.
        </p>
      ) : null}
      {!signed && blockers.length > 0 && (
        <div>
          <p className="text-sm font-medium text-gray-900">Before signing:</p>
          <ul className="list-disc pl-5 text-sm text-red-800">
            {blockers.map((b) => (
              <li key={b}>{b}</li>
            ))}
          </ul>
        </div>
      )}
      {signed && (
        <Field label="Reason for the amendment" help="Required to sign a changed version (at least 10 characters)">
          {(p) => (
            <Textarea {...p} rows={2} maxLength={2000} value={reason} onChange={(e) => setReason(e.target.value)} />
          )}
        </Field>
      )}
      <Button onClick={sign} loading={busy} disabled={signed ? reason.trim().length < 10 : blockers.length > 0}>
        {signed ? 'Sign amendment' : 'Sign encounter'}
      </Button>
      <p className="text-xs text-gray-700">
        You will be asked to confirm your identity before the signature is recorded.
      </p>
      {error && (
        <p role="alert" className="text-sm text-red-700">
          {error}
        </p>
      )}
    </section>
  );
}

const show = (v: unknown): string =>
  v === null || v === undefined
    ? '—'
    : Array.isArray(v)
      ? v
          .map((x) =>
            typeof x === 'object' && x && 'display' in x ? String((x as { display: unknown }).display) : show(x),
          )
          .join('; ')
      : typeof v === 'object'
        ? Object.values(v as Record<string, unknown>)
            .map(show)
            .join(' · ')
        : String(v);

export function VersionHistory({
  encounterId,
  signedVersionNo,
}: {
  encounterId: string;
  signedVersionNo: number | null;
}) {
  const list = useApiQuery('/v1/encounters/{id}/versions', { path: { id: encounterId } });
  // A new signature (or amendment) adds a version: reload the list.
  const { refetch } = list;
  React.useEffect(() => {
    void refetch();
  }, [signedVersionNo, refetch]);
  const [open, setOpen] = React.useState<number | null>(null);
  const detail = useApiQuery(
    '/v1/encounters/{id}/versions/{versionNo}',
    { path: { id: encounterId, versionNo: open ?? 0 } },
    { enabled: open !== null },
  );
  const versions = list.data?.data ?? [];
  if (!versions.length) return null;
  const d: VersionDetail | undefined = detail.data?.data;
  return (
    <section aria-labelledby="versions-title" className="space-y-2 rounded-2xl border border-gray-200 bg-white p-4">
      <h3 id="versions-title" className="text-base font-semibold text-gray-900">
        Version history
      </h3>
      <ul className="space-y-1 text-sm text-gray-900">
        {versions.map((v) => (
          <li key={v.versionNo} className="flex flex-wrap items-center gap-2">
            <span>
              Version {v.versionNo} · {formatDateDMY(String(v.signedAt))} · {v.signedBy}
              {v.amendmentReason ? ` · amended: ${v.amendmentReason}` : ''}
            </span>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setOpen(open === v.versionNo ? null : v.versionNo)}
              aria-expanded={open === v.versionNo}
            >
              {open === v.versionNo ? `Hide version ${v.versionNo}` : `View version ${v.versionNo}`}
            </Button>
          </li>
        ))}
      </ul>
      {open !== null && d && (
        <div className="rounded-xl border border-gray-300 p-3 text-sm">
          <p className="font-medium text-gray-900">
            Version {d.versionNo} — {d.changes.length ? 'changes from the version before' : 'no changes listed'}
          </p>
          <table className="mt-2 w-full text-left">
            <caption className="sr-only">Changes in version {d.versionNo}</caption>
            <thead>
              <tr>
                <th scope="col" className="pr-2">
                  Field
                </th>
                <th scope="col" className="pr-2">
                  Before
                </th>
                <th scope="col">After</th>
              </tr>
            </thead>
            <tbody>
              {d.changes.map((c) => (
                <tr key={c.id} className="align-top">
                  <th scope="row" className="pr-2 font-normal text-gray-800">
                    {c.label}
                  </th>
                  <td className="pr-2 text-gray-700">{show(c.before)}</td>
                  <td className="text-gray-900">{show(c.after)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-2 break-all text-xs text-gray-600">Content hash {d.contentHash}</p>
        </div>
      )}
    </section>
  );
}
