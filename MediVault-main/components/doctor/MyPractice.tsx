import * as React from 'react';
import { Button } from '../ui/button';
import { Field, Input, Select } from '../ui/field';
import { EmptyState, ErrorState, Skeleton } from '../ui/states';
import { requestIdOf, useApiQuery } from '../../lib/api/query';
import { apiSend } from '../../lib/api/typed';
import { errorMessage, idempotencyKey } from '../../utils/api';

// "My practice" for the doctor who owns an independent practice (decision 2026-10-06): the
// verification status, correcting and resubmitting a rejected application, and — once
// approved — the practice's non-clinician staff. Changes ask for a fresh identity check
// (step-up), which the API client prompts for. Doctors are never added here.

const STAFF_ROLES = [
  ['receptionist', 'Receptionist'],
  ['nurse', 'Nurse'],
  ['billing_staff', 'Billing'],
  ['pharmacist', 'Pharmacist'],
  ['lab_technician', 'Lab technician'],
] as const;
type StaffRole = (typeof STAFF_ROLES)[number][0];
const ROLE_LABEL = Object.fromEntries(STAFF_ROLES) as Record<StaffRole, string>;
const PHONE = /^\+91[2-9]\d{9}$/;

type Notice = { kind: 'ok' | 'error'; text: string } | null;
const NoticeLine = ({ notice }: { notice: Notice }) =>
  notice && (
    <p
      role={notice.kind === 'error' ? 'alert' : 'status'}
      className={`text-sm ${notice.kind === 'error' ? 'text-red-700' : 'text-teal-800'}`}
    >
      {notice.text}
    </p>
  );

function Resubmit({ onDone }: { onDone: () => Promise<unknown> }) {
  const [addressLine1, setAddress] = React.useState('');
  const [phone, setPhone] = React.useState('+91');
  const [notice, setNotice] = React.useState<Notice>(null);
  const [saving, setSaving] = React.useState(false);
  async function send() {
    const body = {
      ...(addressLine1.trim().length >= 3 && { addressLine1: addressLine1.trim() }),
      ...(PHONE.test(phone) && { phone }),
    };
    setSaving(true);
    setNotice(null);
    try {
      await apiSend('post', '/v1/hospitals/me/resubmit', { body });
      await onDone();
    } catch (err) {
      setNotice({ kind: 'error', text: errorMessage(err) || 'The application could not be resubmitted.' });
    } finally {
      setSaving(false);
    }
  }
  return (
    <div className="space-y-3">
      <p className="text-sm text-gray-800">Correct what the reviewer asked for (leave a field unchanged to keep it).</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Corrected address">
          {(p) => <Input {...p} value={addressLine1} onChange={(e) => setAddress(e.target.value)} />}
        </Field>
        <Field label="Corrected practice phone">
          {(p) => <Input {...p} type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />}
        </Field>
      </div>
      <Button onClick={send} loading={saving}>
        Resubmit for verification
      </Button>
      <NoticeLine notice={notice} />
    </div>
  );
}

function Staff() {
  const q = useApiQuery('/v1/staff', { query: { limit: 100 } });
  const [form, setForm] = React.useState({ fullName: '', role: 'receptionist' as StaffRole, phone: '+91', email: '' });
  const [notice, setNotice] = React.useState<Notice>(null);
  const [saving, setSaving] = React.useState(false);
  const key = React.useRef(idempotencyKey());

  async function add() {
    if (form.fullName.trim().length < 2 || !PHONE.test(form.phone) || !form.email.includes('@'))
      return setNotice({ kind: 'error', text: 'Enter a name, a +91 mobile number and an e-mail address.' });
    setSaving(true);
    setNotice(null);
    try {
      await apiSend(
        'post',
        '/v1/staff',
        { body: { ...form, fullName: form.fullName.trim(), email: form.email.trim() } },
        { headers: { 'Idempotency-Key': key.current } },
      );
      key.current = idempotencyKey();
      setNotice({ kind: 'ok', text: `${form.fullName.trim()} was added and sent a sign-in invitation.` });
      setForm({ fullName: '', role: 'receptionist', phone: '+91', email: '' });
      await q.refetch();
    } catch (err) {
      setNotice({ kind: 'error', text: errorMessage(err) || 'The staff member could not be added.' });
    } finally {
      setSaving(false);
    }
  }

  return (
    <section aria-labelledby="staff" className="space-y-3 rounded-2xl border border-gray-200 bg-white p-4">
      <h2 id="staff" className="text-lg font-semibold text-gray-900">
        Staff
      </h2>
      {q.isPending ? (
        <Skeleton lines={3} />
      ) : q.isError ? (
        <ErrorState message="Staff could not be loaded." requestId={requestIdOf(q.error)} onRetry={() => q.refetch()} />
      ) : q.data.data.length === 0 ? (
        <EmptyState title="No staff yet" />
      ) : (
        <ul className="divide-y divide-gray-100 text-sm">
          {q.data.data.map((s) => (
            <li key={s.id} className="flex flex-wrap justify-between gap-2 py-2">
              <span className="font-medium text-gray-900">{s.fullName}</span>
              <span className="text-gray-700">
                {ROLE_LABEL[s.role]} · {s.hasAccount ? 'signed up' : 'invited'}
              </span>
            </li>
          ))}
        </ul>
      )}
      <h3 className="pt-2 text-base font-semibold text-gray-900">Add a staff member</h3>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Full name" required>
          {(p) => (
            <Input {...p} value={form.fullName} onChange={(e) => setForm({ ...form, fullName: e.target.value })} />
          )}
        </Field>
        <Field label="Role" required>
          {(p) => (
            <Select {...p} value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as StaffRole })}>
              {STAFF_ROLES.map(([v, label]) => (
                <option key={v} value={v}>
                  {label}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Mobile" required>
          {(p) => (
            <Input {...p} type="tel" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
          )}
        </Field>
        <Field label="E-mail" required help="The sign-in invitation is sent here">
          {(p) => (
            <Input
              {...p}
              type="email"
              value={form.email}
              onChange={(e) => setForm({ ...form, email: e.target.value })}
            />
          )}
        </Field>
      </div>
      <Button onClick={add} loading={saving}>
        Add and invite
      </Button>
      <NoticeLine notice={notice} />
    </section>
  );
}

export default function MyPractice() {
  const q = useApiQuery('/v1/hospitals/me');
  if (q.isPending) return <Skeleton lines={6} />;
  if (q.isError)
    return (
      <ErrorState
        message="Your practice could not be loaded."
        requestId={requestIdOf(q.error)}
        onRetry={() => q.refetch()}
      />
    );
  const h = q.data.data;
  if (h.kind !== 'INDEPENDENT_PRACTICE')
    return <EmptyState title="Your hospital's administrators manage its details and staff." />;
  return (
    <div className="mx-auto max-w-3xl space-y-4 p-4">
      <h1 className="text-2xl font-semibold text-gray-900">My practice</h1>
      <section aria-labelledby="practice" className="space-y-2 rounded-2xl border border-gray-200 bg-white p-4 text-sm">
        <h2 id="practice" className="text-lg font-semibold text-gray-900">
          {h.name}
        </h2>
        <p className="text-gray-800">
          {[h.addressLine1, h.addressLine2, h.city, h.state, h.pincode].filter(Boolean).join(', ')} · {h.phone}
        </p>
        {h.status === 'pending' && (
          <p role="status" className="rounded-lg bg-blue-50 px-3 py-2 text-blue-900">
            Under review: a MediVault administrator is verifying your council registration and practice details. You
            will be notified of the decision.
          </p>
        )}
        {h.status === 'approved' && (
          <p className="rounded-lg bg-teal-50 px-3 py-2 text-teal-900">Verified — your practice is active.</p>
        )}
        {h.status === 'suspended' && (
          <p role="alert" className="rounded-lg bg-amber-50 px-3 py-2 text-amber-900">
            Your practice is suspended by MediVault. Contact support for details.
          </p>
        )}
        {h.status === 'rejected' && (
          <div className="space-y-3">
            <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-red-900">
              Not approved{h.rejectionReason ? `: ${h.rejectionReason}` : '.'}
            </p>
            <Resubmit onDone={() => q.refetch()} />
          </div>
        )}
      </section>
      {h.status === 'approved' && <Staff />}
    </div>
  );
}
