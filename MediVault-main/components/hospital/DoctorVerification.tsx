import * as React from 'react';
import { Button } from '../ui/button';
import { Field, Textarea } from '../ui/field';
import { ErrorState, Skeleton } from '../ui/states';
import { requestIdOf, useApiQuery } from '../../lib/api/query';
import { apiSend, type Output } from '../../lib/api/typed';
import { errorMessage } from '../../utils/api';
import { downloadFile } from '../../utils/files';
import { formatDateDMY } from '../../utils/helpers';

// Credential verification by the hospital admin (brief §7.0.1): the doctor's submitted onboarding,
// the workspace their specialty opens (and whether their registered profession fits it — a
// mismatch blocks approval), their signature and documents (downloads are audited). Approving
// and rejecting re-authenticate (step-up); rejecting needs the reason the doctor will see.

type Review = Output<'/v1/hospitals/me/doctors/{doctorId}/onboarding', 'get'>['data'];
const PROFESSIONS: Record<string, string> = {
  MEDICAL_PRACTITIONER: 'Medical practitioner',
  DENTAL_SURGEON: 'Dental surgeon',
  CLINICAL_PSYCHOLOGIST: 'Clinical psychologist',
  COUNSELLOR: 'Counsellor',
  DIETITIAN: 'Dietitian',
  PHYSIOTHERAPIST: 'Physiotherapist',
};

export default function DoctorVerification({
  doctorId,
  onDecided,
}: {
  doctorId: string;
  onDecided: (status: string) => void;
}) {
  const q = useApiQuery('/v1/hospitals/me/doctors/{doctorId}/onboarding', { path: { doctorId } });
  const [rejecting, setRejecting] = React.useState(false);
  const [reason, setReason] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [status, setStatus] = React.useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  if (q.isPending) return <Skeleton lines={6} />;
  if (q.isError)
    return (
      <ErrorState
        message="The doctor's onboarding could not be loaded."
        requestId={requestIdOf(q.error)}
        onRetry={() => q.refetch()}
      />
    );
  const r: Review = q.data.data;
  const p = r.profile;
  const awaiting = r.status === 'pending_hospital' && !!r.submittedAt;

  async function decide(decision: 'approve' | 'reject') {
    if (decision === 'reject' && reason.trim().length < 5)
      return setStatus({ kind: 'error', text: 'Give the reason the doctor will see (at least 5 characters)' });
    setBusy(true);
    setStatus(null);
    try {
      const res = await apiSend('post', '/v1/hospitals/me/doctors/{doctorId}/verify', {
        path: { doctorId },
        body: decision === 'approve' ? { decision } : { decision, reason: reason.trim() },
      });
      setStatus({
        kind: 'ok',
        text:
          decision === 'approve'
            ? 'Verified — the doctor can now work clinically.'
            : 'Returned to the doctor for correction.',
      });
      setRejecting(false);
      setReason('');
      await q.refetch();
      onDecided(res.data.status);
    } catch (err) {
      setStatus({ kind: 'error', text: errorMessage(err) || 'The decision was not recorded' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      aria-labelledby="verification"
      className="space-y-3 rounded-2xl border border-gray-200 bg-white p-5 text-sm"
    >
      <h2 id="verification" className="text-base font-semibold text-gray-900">
        Credential verification
      </h2>
      {!r.submittedAt ? (
        <p className="text-gray-700">The doctor has not submitted their onboarding yet.</p>
      ) : (
        <p className="text-gray-700">
          Submitted {formatDateDMY(String(r.submittedAt))}
          {r.status === 'approved'
            ? ' · verified'
            : r.status === 'rejected'
              ? ' · returned for correction'
              : ' · awaiting your verification'}
        </p>
      )}
      <dl className="grid gap-2 sm:grid-cols-2">
        {(
          [
            ['Qualifications', p.degree],
            ['Registration', [p.medicalCouncil, p.medicalCouncilRegNo].filter(Boolean).join(' ')],
            ['HPR ID', p.hprId],
            ['Registered profession', PROFESSIONS[p.professionType ?? ''] ?? p.professionType],
            ['Specialty', [p.specialization, p.subspecialty].filter(Boolean).join(' — ')],
            ['Department', p.department],
            [
              'Consultation modes',
              p.consultationModes.map((m) => (m === 'TELE' ? 'Teleconsultation' : 'In person')).join(', '),
            ],
            ['Signature', r.hasSignature ? 'On file' : 'Missing'],
          ] as const
        ).map(([k, v]) => (
          <div key={k}>
            <dt className="font-medium text-gray-900">{k}</dt>
            <dd className="text-gray-800">{v || '—'}</dd>
          </div>
        ))}
      </dl>
      <div
        className={`rounded-xl border-2 p-3 ${r.workspace.problem ? 'border-red-700 bg-red-50 text-red-900' : 'border-gray-300 bg-gray-50 text-gray-900'}`}
        role={r.workspace.problem ? 'alert' : 'status'}
      >
        <p>
          <span className="font-medium">Workspace: </span>
          {r.workspace.label}
          {!r.workspace.mapped && ' (specialty not in the list — General until the platform maps it)'}
        </p>
        {r.workspace.problem && (
          <p className="font-medium">
            {r.workspace.problem}. Correct the profession or the specialty before verifying.
          </p>
        )}
      </div>
      <div>
        <p className="font-medium text-gray-900">Documents</p>
        {r.documents.length === 0 ? (
          <p className="text-gray-700">None uploaded.</p>
        ) : (
          <ul className="mt-1 space-y-1">
            {r.documents.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center gap-2">
                <span>
                  {d.label} — {d.filename} ({formatDateDMY(String(d.createdAt))})
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    void downloadFile(`/v1/hospitals/me/doctors/${doctorId}/documents/${d.id}/file`, d.filename)
                  }
                >
                  Download {d.label.toLowerCase()}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {awaiting && (
        <div className="space-y-2">
          {rejecting ? (
            <>
              <Field label="Reason (shown to the doctor)" required>
                {(c) => (
                  <Textarea
                    {...c}
                    rows={2}
                    maxLength={1000}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                  />
                )}
              </Field>
              <div className="flex flex-wrap gap-2">
                <Button variant="destructive" loading={busy} onClick={() => void decide('reject')}>
                  Return to the doctor
                </Button>
                <Button variant="ghost" onClick={() => setRejecting(false)}>
                  Cancel
                </Button>
              </div>
            </>
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button loading={busy} disabled={!!r.workspace.problem} onClick={() => void decide('approve')}>
                Verify credentials
              </Button>
              <Button variant="secondary" onClick={() => setRejecting(true)}>
                Return for correction
              </Button>
            </div>
          )}
        </div>
      )}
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
