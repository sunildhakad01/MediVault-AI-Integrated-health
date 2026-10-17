import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button } from '../ui/button';
import { Field, Input, Select, Textarea } from '../ui/field';
import { ToggleChip } from '../ui/choice';
import { ErrorState, Skeleton } from '../ui/states';
import { requestIdOf, useApiQuery } from '../../lib/api/query';
import { apiSend, type Output } from '../../lib/api/typed';
import apiClient, { errorMessage, idempotencyKey } from '../../utils/api';
import { downloadFile, imageBlob } from '../../utils/files';
import { formatDateDMY } from '../../utils/helpers';

// The clinician's first-login wizard (brief §7.0.1): professional details with the specialty
// chosen from the controlled list (the workspace it opens is shown, with any profession mismatch
// the hospital would block), the signature image and credential documents (N-32), then
// submission for the hospital's verification. The hospital and the registered profession come
// from the registration and are not edited here.

type Onboarding = Output<'/v1/doctors/me/onboarding', 'get'>['data'];
type Status = { kind: 'ok' | 'error'; text: string } | null;
const LANGUAGES = [
  'Hindi',
  'English',
  'Marathi',
  'Bengali',
  'Tamil',
  'Telugu',
  'Kannada',
  'Malayalam',
  'Gujarati',
  'Punjabi',
  'Urdu',
  'Odia',
];
const DOC_KINDS = [
  ['REGISTRATION_CERTIFICATE', 'Council registration certificate (required)'],
  ['DEGREE_CERTIFICATE', 'Degree certificate'],
  ['IDENTITY_PROOF', 'Proof of identity'],
  ['OTHER', 'Other document'],
] as const;
const PROFESSIONS: Record<string, string> = {
  MEDICAL_PRACTITIONER: 'Medical practitioner',
  DENTAL_SURGEON: 'Dental surgeon',
  CLINICAL_PSYCHOLOGIST: 'Clinical psychologist',
  COUNSELLOR: 'Counsellor',
  DIETITIAN: 'Dietitian',
  PHYSIOTHERAPIST: 'Physiotherapist',
};
const STATUS_TEXT: Record<string, string> = {
  pending_hospital: 'Awaiting verification by your hospital',
  pending_admin: 'Awaiting verification by MediVault',
  rejected: 'Returned for correction',
  approved: 'Verified',
};

const StatusLine = ({ status }: { status: Status }) =>
  status ? (
    <p
      role={status.kind === 'error' ? 'alert' : 'status'}
      className={status.kind === 'error' ? 'text-sm text-red-700' : 'text-sm text-teal-800'}
    >
      {status.text}
    </p>
  ) : null;

function SignaturePreview({ version }: { version: number }) {
  const q = useQuery({
    queryKey: ['my-signature', version],
    queryFn: () => imageBlob('/v1/doctors/me/signature') as Promise<Blob>,
    retry: false,
  });
  const url = React.useMemo(() => (q.data ? URL.createObjectURL(q.data) : null), [q.data]);
  React.useEffect(() => () => (url ? URL.revokeObjectURL(url) : undefined), [url]);
  if (!url) return null;
  // eslint-disable-next-line @next/next/no-img-element -- an in-memory object URL of the clinician's own signature
  return <img src={url} alt="Your signature as stored" className="h-16 rounded border border-gray-200 bg-white" />;
}

function Details({ w, onSaved }: { w: Onboarding; onSaved: () => Promise<unknown> }) {
  const p = w.profile;
  const [f, setF] = React.useState({
    fullName: p.fullName,
    degree: p.degree ?? '',
    medicalCouncil: p.medicalCouncil ?? '',
    medicalCouncilRegNo: p.medicalCouncilRegNo ?? '',
    hprId: p.hprId ?? '',
    department: p.department ?? '',
    specialization: p.specialization ?? '',
    subspecialty: p.subspecialty ?? '',
    experienceYears: String(p.experienceYears),
    languagesSpoken: p.languagesSpoken,
    consultationModes: p.consultationModes,
    feeRupees: String(p.consultationFeePaise / 100),
    bio: p.bio ?? '',
  });
  const [busy, setBusy] = React.useState(false);
  const [status, setStatus] = React.useState<Status>(null);
  const set = (patch: Partial<typeof f>) => setF((x) => ({ ...x, ...patch }));
  const toggle = (k: 'languagesSpoken' | 'consultationModes', v: string, on: boolean) =>
    set({ [k]: on ? [...f[k], v] : f[k].filter((x) => x !== v) } as Partial<typeof f>);

  async function save() {
    setBusy(true);
    setStatus(null);
    try {
      await apiSend('put', '/v1/doctors/me/onboarding', {
        body: {
          version: w.version,
          fullName: f.fullName.trim(),
          degree: f.degree.trim(),
          medicalCouncil: f.medicalCouncil.trim(),
          medicalCouncilRegNo: f.medicalCouncilRegNo.trim(),
          hprId: f.hprId.trim() || null,
          department: f.department.trim() || null,
          specialization: f.specialization,
          subspecialty: f.subspecialty.trim() || null,
          experienceYears: Number(f.experienceYears) || 0,
          languagesSpoken: f.languagesSpoken,
          consultationModes: f.consultationModes as Array<'IN_PERSON' | 'TELE'>,
          consultationFeePaise: Math.round((Number(f.feeRupees) || 0) * 100),
          bio: f.bio.trim() || null,
        },
      });
      await onSaved();
      setStatus({ kind: 'ok', text: 'Details saved.' });
    } catch (err) {
      setStatus({ kind: 'error', text: errorMessage(err) || 'Your details were not saved' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="details" className="space-y-3 rounded-2xl border border-gray-200 bg-white p-4">
      <h2 id="details" className="text-lg font-semibold text-gray-900">
        1. Professional details
      </h2>
      <dl className="grid gap-2 text-sm sm:grid-cols-2">
        <div>
          <dt className="font-medium text-gray-900">{w.hospital?.independent ? 'Practice' : 'Hospital'}</dt>
          <dd className="text-gray-800">{w.hospital?.name ?? '—'}</dd>
        </div>
        <div>
          <dt className="font-medium text-gray-900">Registered profession</dt>
          <dd className="text-gray-800">
            {PROFESSIONS[p.professionType ?? ''] ?? 'Not recorded'}{' '}
            <span className="text-gray-600">(set at registration; verified by your hospital)</span>
          </dd>
        </div>
      </dl>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Full name" required>
          {(c) => (
            <Input {...c} value={f.fullName} maxLength={200} onChange={(e) => set({ fullName: e.target.value })} />
          )}
        </Field>
        <Field label="Qualifications" required help="e.g. MBBS, MD (Dermatology)">
          {(c) => <Input {...c} value={f.degree} maxLength={200} onChange={(e) => set({ degree: e.target.value })} />}
        </Field>
        <Field label="Registration authority" required help="The council you are registered with">
          {(c) => (
            <Input
              {...c}
              value={f.medicalCouncil}
              maxLength={200}
              onChange={(e) => set({ medicalCouncil: e.target.value })}
            />
          )}
        </Field>
        <Field label="Registration number" required>
          {(c) => (
            <Input
              {...c}
              value={f.medicalCouncilRegNo}
              maxLength={50}
              onChange={(e) => set({ medicalCouncilRegNo: e.target.value })}
            />
          )}
        </Field>
        <Field label="HPR ID" help="Healthcare Professionals Registry (optional)">
          {(c) => <Input {...c} value={f.hprId} maxLength={30} onChange={(e) => set({ hprId: e.target.value })} />}
        </Field>
        {!w.hospital?.independent && (
          <Field label="Department" required>
            {(c) => (
              <Select {...c} value={f.department} onChange={(e) => set({ department: e.target.value })}>
                <option value="">Choose…</option>
                {[...new Set([...(f.department ? [f.department] : []), ...w.departments])].map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        )}
        <Field label="Specialty" required help="From the list — it decides which clinical workspace you use">
          {(c) => (
            <Select {...c} value={f.specialization} onChange={(e) => set({ specialization: e.target.value })}>
              <option value="">Choose…</option>
              {[
                ...new Set([
                  ...(f.specialization && !w.specialties.includes(f.specialization) ? [f.specialization] : []),
                  ...w.specialties,
                ]),
              ].map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Subspecialty" help="Optional">
          {(c) => (
            <Input
              {...c}
              value={f.subspecialty}
              maxLength={200}
              onChange={(e) => set({ subspecialty: e.target.value })}
            />
          )}
        </Field>
        <Field label="Years of practice">
          {(c) => (
            <Input
              {...c}
              inputMode="numeric"
              value={f.experienceYears}
              onChange={(e) => set({ experienceYears: e.target.value })}
            />
          )}
        </Field>
        <Field label="Consultation fee (₹)">
          {(c) => (
            <Input
              {...c}
              inputMode="decimal"
              value={f.feeRupees}
              onChange={(e) => set({ feeRupees: e.target.value })}
            />
          )}
        </Field>
      </div>
      <fieldset>
        <legend className="mb-1 text-sm font-medium text-gray-900">
          Consultation modes
          <span className="text-red-700" aria-hidden="true">
            {' '}
            *
          </span>
        </legend>
        <div className="flex flex-wrap gap-2">
          {(
            [
              ['IN_PERSON', 'In person'],
              ['TELE', 'Teleconsultation'],
            ] as const
          ).map(([v, label]) => (
            <ToggleChip
              key={v}
              pressed={f.consultationModes.includes(v)}
              onPressedChange={(on) => toggle('consultationModes', v, on)}
            >
              {label}
            </ToggleChip>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend className="mb-1 text-sm font-medium text-gray-900">Languages</legend>
        <div className="flex flex-wrap gap-2">
          {LANGUAGES.map((l) => (
            <ToggleChip
              key={l}
              pressed={f.languagesSpoken.includes(l)}
              onPressedChange={(on) => toggle('languagesSpoken', l, on)}
            >
              {l}
            </ToggleChip>
          ))}
        </div>
      </fieldset>
      <Field label="Short professional profile">
        {(c) => (
          <Textarea {...c} rows={3} maxLength={2000} value={f.bio} onChange={(e) => set({ bio: e.target.value })} />
        )}
      </Field>
      <div className="rounded-xl border border-gray-300 bg-gray-50 p-3 text-sm" role="status">
        <p>
          <span className="font-medium">Workspace for {w.profile.specialization ?? 'this specialty'}: </span>
          {w.workspace.label}
          {!w.workspace.mapped && ' (this specialty is not in the list yet — General until the platform maps it)'}
        </p>
        {w.workspace.problem && (
          <p className="mt-1 font-medium text-red-800">
            {w.workspace.problem}. Your hospital cannot verify this combination.
          </p>
        )}
      </div>
      <Button onClick={save} loading={busy}>
        Save details
      </Button>
      <StatusLine status={status} />
    </section>
  );
}

function Uploads({ w, onSaved }: { w: Onboarding; onSaved: () => Promise<unknown> }) {
  const [kind, setKind] = React.useState<string>('REGISTRATION_CERTIFICATE');
  const [busy, setBusy] = React.useState<string | null>(null);
  const [status, setStatus] = React.useState<Status>(null);
  const sigRef = React.useRef<HTMLInputElement>(null);
  const docRef = React.useRef<HTMLInputElement>(null);

  async function upload(path: string, file: File | undefined, extra: Record<string, string>, label: string) {
    if (!file) return setStatus({ kind: 'error', text: 'Choose the file first' });
    const form = new FormData();
    form.append('file', file);
    for (const [k, v] of Object.entries(extra)) form.append(k, v);
    setBusy(label);
    setStatus(null);
    try {
      await apiClient.post(path, form, { headers: { 'Content-Type': 'multipart/form-data' } });
      await onSaved();
      setStatus({ kind: 'ok', text: `${label} saved.` });
      if (sigRef.current) sigRef.current.value = '';
      if (docRef.current) docRef.current.value = '';
    } catch (err) {
      setStatus({ kind: 'error', text: errorMessage(err) || `${label} was not saved` });
    } finally {
      setBusy(null);
    }
  }

  async function withdraw(id: string, version: number) {
    setBusy('withdraw');
    try {
      await apiSend('post', '/v1/doctors/me/documents/{id}/withdraw', { path: { id }, body: { version } });
      await onSaved();
      setStatus({ kind: 'ok', text: 'Document withdrawn (kept, marked withdrawn).' });
    } catch (err) {
      setStatus({ kind: 'error', text: errorMessage(err) || 'The document was not withdrawn' });
    } finally {
      setBusy(null);
    }
  }

  return (
    <section aria-labelledby="uploads" className="space-y-3 rounded-2xl border border-gray-200 bg-white p-4">
      <h2 id="uploads" className="text-lg font-semibold text-gray-900">
        2. Signature and documents
      </h2>
      <p className="text-sm text-gray-700">
        Stored encrypted and checked for viruses; your hospital reviews them before verifying you.
      </p>
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Signature image (PNG or JPEG)" required>
          {(c) => <input {...c} ref={sigRef} type="file" accept="image/png,image/jpeg" className="block text-sm" />}
        </Field>
        <Button
          variant="secondary"
          loading={busy === 'Signature'}
          onClick={() => void upload('/v1/doctors/me/signature', sigRef.current?.files?.[0], {}, 'Signature')}
        >
          Upload signature
        </Button>
        {w.hasSignature && <SignaturePreview version={w.version} />}
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Document">
          {(c) => (
            <Select {...c} className="w-auto" value={kind} onChange={(e) => setKind(e.target.value)}>
              {DOC_KINDS.map(([k, label]) => (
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
              ref={docRef}
              type="file"
              accept="application/pdf,image/jpeg,image/png"
              className="block text-sm"
            />
          )}
        </Field>
        <Button
          variant="secondary"
          loading={busy === 'Document'}
          onClick={() => void upload('/v1/doctors/me/documents', docRef.current?.files?.[0], { kind }, 'Document')}
        >
          Upload document
        </Button>
      </div>
      {w.documents.length > 0 && (
        <ul className="space-y-1 text-sm" aria-label="Your documents">
          {w.documents.map((d) => (
            <li key={d.id} className="flex flex-wrap items-center gap-2">
              <span>
                {d.label} — {d.filename} ({formatDateDMY(String(d.createdAt))})
              </span>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => void downloadFile(`/v1/doctors/me/documents/${d.id}/file`, d.filename)}
              >
                View {d.label.toLowerCase()}
              </Button>
              {w.editable && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy !== null}
                  onClick={() => void withdraw(d.id, d.version)}
                >
                  Withdraw {d.label.toLowerCase()}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      <StatusLine status={status} />
    </section>
  );
}

export default function OnboardingWizard() {
  const q = useApiQuery('/v1/doctors/me/onboarding');
  const [busy, setBusy] = React.useState(false);
  const [status, setStatus] = React.useState<Status>(null);
  const [submitKey, setSubmitKey] = React.useState(idempotencyKey);
  if (q.isPending) return <Skeleton lines={10} />;
  if (q.isError)
    return (
      <ErrorState
        message="Your onboarding could not be loaded."
        requestId={requestIdOf(q.error)}
        onRetry={() => q.refetch()}
      />
    );
  const w = q.data.data;
  const refresh = () => q.refetch();

  async function submit() {
    setBusy(true);
    setStatus(null);
    try {
      await apiSend(
        'post',
        '/v1/doctors/me/onboarding/submit',
        { body: { version: w.version } },
        { headers: { 'Idempotency-Key': submitKey } },
      );
      await q.refetch();
      setSubmitKey(idempotencyKey());
      setStatus({ kind: 'ok', text: 'Submitted — your hospital has been told and will verify your credentials.' });
    } catch (err) {
      if ((err as { response?: unknown }).response) setSubmitKey(idempotencyKey());
      setStatus({ kind: 'error', text: errorMessage(err) || 'Your onboarding was not submitted' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-4xl space-y-4 p-4">
      <h1 className="text-2xl font-semibold text-gray-900">Your onboarding</h1>
      <div
        role="status"
        className={`rounded-xl border-2 p-3 text-sm ${w.status === 'approved' ? 'border-teal-700 bg-teal-50 text-teal-900' : w.status === 'rejected' ? 'border-red-700 bg-red-50 text-red-900' : 'border-amber-600 bg-amber-50 text-amber-900'}`}
      >
        <p className="font-medium">
          {STATUS_TEXT[w.status] ?? w.status}
          {w.submittedAt && w.status !== 'approved' ? ` — submitted ${formatDateDMY(String(w.submittedAt))}` : ''}
        </p>
        {w.rejectionReason && <p>Reason: {w.rejectionReason}</p>}
        {w.status !== 'approved' && <p>Clinical work opens once your credentials are verified.</p>}
      </div>
      {w.editable ? (
        <>
          <Details key={w.version} w={w} onSaved={refresh} />
          <Uploads w={w} onSaved={refresh} />
          <section
            aria-labelledby="submit"
            className="space-y-2 rounded-2xl border border-gray-200 bg-white p-4 text-sm"
          >
            <h2 id="submit" className="text-lg font-semibold text-gray-900">
              3. Submit for verification
            </h2>
            {w.missing.length > 0 ? (
              <>
                <p>Still needed:</p>
                <ul className="list-disc pl-5">
                  {w.missing.map((m) => (
                    <li key={m}>{m}</li>
                  ))}
                </ul>
              </>
            ) : (
              <p>Everything required is in place.</p>
            )}
            <Button onClick={submit} loading={busy} disabled={w.missing.length > 0}>
              Submit for verification
            </Button>
            <StatusLine status={status} />
          </section>
        </>
      ) : (
        <section className="space-y-1 rounded-2xl border border-gray-200 bg-white p-4 text-sm">
          <p>
            <span className="font-medium">Specialty: </span>
            {w.profile.specialization} · {w.workspace.label} workspace
          </p>
          <p>
            <span className="font-medium">Registration: </span>
            {w.profile.medicalCouncil} {w.profile.medicalCouncilRegNo}
          </p>
          <p className="text-gray-700">Registration details are now changed by your hospital.</p>
        </section>
      )}
    </div>
  );
}
