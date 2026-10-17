import * as React from 'react';
import { Button } from '../ui/button';
import { Field, Select } from '../ui/field';
import { ErrorState, Skeleton } from '../ui/states';
import { requestIdOf, useApiQuery } from '../../lib/api/query';
import { apiSend } from '../../lib/api/typed';
import apiClient, { errorMessage } from '../../utils/api';
import { downloadFile } from '../../utils/files';
import { formatDateDMY } from '../../utils/helpers';

// Documents filed with the hospital's application (N-32): stored encrypted and checked for
// viruses, reviewed by the MediVault verification team; a document filed in error is withdrawn
// (kept, marked withdrawn), never deleted.

const KINDS = [
  ['ESTABLISHMENT_REGISTRATION', 'Establishment registration'],
  ['OWNERSHIP_PROOF', 'Proof of ownership or lease'],
  ['IDENTITY_PROOF', 'Proof of identity (authorised signatory)'],
  ['OTHER', 'Other document'],
] as const;

export default function HospitalApplicationDocuments() {
  const q = useApiQuery('/v1/hospitals/me/documents');
  const [kind, setKind] = React.useState<string>('ESTABLISHMENT_REGISTRATION');
  const [busy, setBusy] = React.useState(false);
  const [status, setStatus] = React.useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const fileRef = React.useRef<HTMLInputElement>(null);
  if (q.isPending) return <Skeleton lines={3} />;
  if (q.isError)
    return (
      <ErrorState
        message="Your documents could not be loaded."
        requestId={requestIdOf(q.error)}
        onRetry={() => q.refetch()}
      />
    );
  const docs = q.data.data;

  async function upload() {
    const file = fileRef.current?.files?.[0];
    if (!file) return setStatus({ kind: 'error', text: 'Choose the file first' });
    const form = new FormData();
    form.append('file', file);
    form.append('kind', kind);
    setBusy(true);
    setStatus(null);
    try {
      await apiClient.post('/v1/hospitals/me/documents', form, { headers: { 'Content-Type': 'multipart/form-data' } });
      if (fileRef.current) fileRef.current.value = '';
      await q.refetch();
      setStatus({ kind: 'ok', text: 'Document filed — the verification team can see it.' });
    } catch (err) {
      setStatus({ kind: 'error', text: errorMessage(err) || 'The document was not filed' });
    } finally {
      setBusy(false);
    }
  }

  async function withdraw(id: string, version: number) {
    setBusy(true);
    try {
      await apiSend('post', '/v1/hospitals/me/documents/{documentId}/withdraw', {
        path: { documentId: id },
        body: { version },
      });
      await q.refetch();
      setStatus({ kind: 'ok', text: 'Document withdrawn (kept, marked withdrawn).' });
    } catch (err) {
      setStatus({ kind: 'error', text: errorMessage(err) || 'The document was not withdrawn' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      aria-labelledby="app-docs"
      className="mx-auto max-w-md space-y-3 rounded-xl border border-gray-200 bg-white p-4 text-left text-sm"
    >
      <h3 id="app-docs" className="font-semibold text-gray-900">
        Documents for verification
      </h3>
      {docs.length === 0 ? (
        <p className="text-gray-700">No documents filed yet.</p>
      ) : (
        <ul className="space-y-1">
          {docs.map((d) => (
            <li key={d.id} className="flex flex-wrap items-center gap-2">
              <span>
                {d.label} — {d.filename} ({formatDateDMY(String(d.createdAt))})
              </span>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => void downloadFile(`/v1/hospitals/me/documents/${d.id}/file`, d.filename)}
              >
                View {d.label.toLowerCase()}
              </Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => void withdraw(d.id, d.version)}>
                Withdraw {d.label.toLowerCase()}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-end gap-2">
        <Field label="Document">
          {(c) => (
            <Select {...c} className="w-auto" value={kind} onChange={(e) => setKind(e.target.value)}>
              {KINDS.map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="File (PDF or image)">
          {(c) => (
            <input
              {...c}
              ref={fileRef}
              type="file"
              accept="application/pdf,image/jpeg,image/png"
              className="block text-sm"
            />
          )}
        </Field>
        <Button size="sm" loading={busy} onClick={() => void upload()}>
          File document
        </Button>
      </div>
      {status && (
        <p
          role={status.kind === 'error' ? 'alert' : 'status'}
          className={status.kind === 'error' ? 'text-red-700' : 'text-teal-800'}
        >
          {status.text}
        </p>
      )}
    </section>
  );
}
