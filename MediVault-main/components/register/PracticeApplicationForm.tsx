import * as React from 'react';
import Link from 'next/link';
import { Button } from '../ui/button';
import { Field, Input, Select } from '../ui/field';
import { apiSend } from '../../lib/api/typed';
import { INDIAN_STATES, MEDICAL_COUNCILS } from '../../lib/india';
import { errorMessage } from '../../utils/api';
import { rupeesToPaise } from '../../utils/money';

// Independent (solo) practice application (decision 2026-10-06): a doctor who practises on
// their own registers themselves and their practice. Nothing is active until a MediVault
// platform administrator verifies the registration; the doctor sets their password from the
// invitation e-mail meanwhile.

const DEGREES = ['MBBS', 'MD', 'MS', 'BDS', 'MDS', 'BAMS', 'BHMS', 'BUMS', 'DNB', 'DM', 'MCh', 'BPT', 'MPT', 'Other'];
const PHONE = /^\+91[2-9]\d{9}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const EMPTY = {
  fullName: '',
  email: '',
  phone: '+91',
  medicalCouncil: '',
  medicalCouncilRegNo: '',
  degree: '',
  specialization: '',
  experienceYears: '',
  fee: '',
  practiceName: '',
  addressLine1: '',
  addressLine2: '',
  city: '',
  state: '',
  pincode: '',
  practicePhone: '+91',
  establishmentRegistrationNumber: '',
};
type Form = typeof EMPTY;
type Errors = Partial<Record<keyof Form | 'declaration', string>>;

function validate(f: Form, declared: boolean): Errors {
  const e: Errors = {};
  const need = (k: keyof Form, label: string, min = 2) => {
    if (f[k].trim().length < min) e[k] = `Enter ${label}`;
  };
  need('fullName', 'your full name');
  if (!EMAIL.test(f.email.trim())) e.email = 'Enter a valid e-mail address';
  if (!PHONE.test(f.phone)) e.phone = 'Use +91 followed by 10 digits';
  need('medicalCouncil', 'your medical council');
  need('medicalCouncilRegNo', 'your registration number', 3);
  need('degree', 'your qualification');
  need('specialization', 'your specialty');
  if (f.experienceYears && !/^\d{1,2}$/.test(f.experienceYears)) e.experienceYears = 'Whole years, 0–70';
  if (rupeesToPaise(f.fee) === null) e.fee = 'Enter the fee in rupees (0 if none)';
  need('practiceName', 'the practice name', 3);
  need('addressLine1', 'the address', 3);
  need('city', 'the city');
  need('state', 'the state');
  if (!/^\d{6}$/.test(f.pincode)) e.pincode = '6 digits';
  if (!PHONE.test(f.practicePhone)) e.practicePhone = 'Use +91 followed by 10 digits';
  if (f.establishmentRegistrationNumber && f.establishmentRegistrationNumber.trim().length < 3)
    e.establishmentRegistrationNumber = 'At least 3 characters, or leave it empty';
  if (!declared) e.declaration = 'Confirm the declaration to apply';
  return e;
}

export default function PracticeApplicationForm() {
  const [f, setF] = React.useState<Form>(EMPTY);
  const [declared, setDeclared] = React.useState(false);
  const [errors, setErrors] = React.useState<Errors>({});
  const [failure, setFailure] = React.useState<string | null>(null);
  const [saving, setSaving] = React.useState(false);
  const [done, setDone] = React.useState<{ id: string; name: string } | null>(null);
  const set = (k: keyof Form) => (ev: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setF((cur) => ({ ...cur, [k]: ev.target.value }));

  async function submit(ev: React.FormEvent) {
    ev.preventDefault();
    const found = validate(f, declared);
    setErrors(found);
    setFailure(null);
    if (Object.keys(found).length) return;
    setSaving(true);
    try {
      const res = await apiSend('post', '/v1/hospitals/practice-applications', {
        body: {
          fullName: f.fullName.trim(),
          email: f.email.trim(),
          phone: f.phone,
          medicalCouncil: f.medicalCouncil,
          medicalCouncilRegNo: f.medicalCouncilRegNo.trim(),
          degree: f.degree,
          specialization: f.specialization.trim(),
          experienceYears: f.experienceYears ? Number(f.experienceYears) : 0,
          consultationFeePaise: rupeesToPaise(f.fee) ?? 0,
          practiceName: f.practiceName.trim(),
          addressLine1: f.addressLine1.trim(),
          ...(f.addressLine2.trim() && { addressLine2: f.addressLine2.trim() }),
          city: f.city.trim(),
          state: f.state,
          pincode: f.pincode,
          practicePhone: f.practicePhone,
          ...(f.establishmentRegistrationNumber.trim() && {
            establishmentRegistrationNumber: f.establishmentRegistrationNumber.trim(),
          }),
          declaration: true,
        },
      });
      setDone({ id: res.data.id, name: res.data.name });
    } catch (err) {
      setFailure(errorMessage(err) || 'The application could not be sent. Check your connection and try again.');
    } finally {
      setSaving(false);
    }
  }

  if (done)
    return (
      <div role="status" className="space-y-3 text-sm text-gray-800">
        <h2 className="text-lg font-semibold text-gray-900">Application received</h2>
        <p>
          <strong>{done.name}</strong> is now waiting for verification by MediVault. Your reference is{' '}
          <span className="font-mono">{done.id}</span>.
        </p>
        <ol className="list-decimal space-y-1 pl-5">
          <li>Open the invitation we e-mailed you and set your password and authenticator app.</li>
          <li>A MediVault administrator checks your council registration and practice details.</li>
          <li>Once approved you can see patients at your practice and add your staff.</li>
        </ol>
        <Link href="/login?as=staff" className="font-medium text-teal-800 underline">
          Go to staff sign-in
        </Link>
      </div>
    );

  const field = (
    k: keyof Form,
    label: string,
    props: React.InputHTMLAttributes<HTMLInputElement> = {},
    help?: string,
  ) => (
    <Field label={label} required={props.required ?? true} error={errors[k]} help={help}>
      {(p) => <Input {...p} value={f[k]} onChange={set(k)} {...props} />}
    </Field>
  );

  return (
    <form onSubmit={submit} noValidate className="space-y-6">
      <fieldset className="space-y-3">
        <legend className="mb-1 text-base font-semibold text-gray-900">About you</legend>
        {field('fullName', 'Full name', { autoComplete: 'name' })}
        <div className="grid gap-3 sm:grid-cols-2">
          {field('email', 'E-mail', { type: 'email', autoComplete: 'email' }, 'Your invitation is sent here')}
          {field('phone', 'Mobile', { type: 'tel', autoComplete: 'tel' })}
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Medical council" required error={errors.medicalCouncil}>
            {(p) => (
              <Select {...p} value={f.medicalCouncil} onChange={set('medicalCouncil')}>
                <option value="">Select…</option>
                {MEDICAL_COUNCILS.map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </Select>
            )}
          </Field>
          {field('medicalCouncilRegNo', 'Council registration number')}
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Qualification" required error={errors.degree}>
            {(p) => (
              <Select {...p} value={f.degree} onChange={set('degree')}>
                <option value="">Select…</option>
                {DEGREES.map((d) => (
                  <option key={d}>{d}</option>
                ))}
              </Select>
            )}
          </Field>
          {field('specialization', 'Specialty', {}, 'e.g. General Medicine, Clinical Nutrition')}
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          {field('experienceYears', 'Years of experience', { inputMode: 'numeric', required: false })}
          {field('fee', 'Consultation fee (₹)', { inputMode: 'decimal' })}
        </div>
      </fieldset>

      <fieldset className="space-y-3">
        <legend className="mb-1 text-base font-semibold text-gray-900">Your practice</legend>
        {field('practiceName', 'Practice name')}
        {field('addressLine1', 'Address', { autoComplete: 'address-line1' })}
        {field('addressLine2', 'Address line 2', { autoComplete: 'address-line2', required: false })}
        <div className="grid gap-3 sm:grid-cols-3">
          {field('city', 'City', { autoComplete: 'address-level2' })}
          <Field label="State" required error={errors.state}>
            {(p) => (
              <Select {...p} value={f.state} onChange={set('state')}>
                <option value="">Select…</option>
                {INDIAN_STATES.map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </Select>
            )}
          </Field>
          {field('pincode', 'PIN code', { inputMode: 'numeric', autoComplete: 'postal-code' })}
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          {field('practicePhone', 'Practice phone', { type: 'tel' })}
          {field(
            'establishmentRegistrationNumber',
            'Establishment registration number',
            { required: false },
            'If your state registers clinics (Clinical Establishments Act); otherwise leave empty',
          )}
        </div>
      </fieldset>

      <div className="space-y-1">
        <label className="flex items-start gap-2 text-sm text-gray-900">
          <input
            type="checkbox"
            className="mt-1 h-4 w-4"
            checked={declared}
            onChange={(e) => setDeclared(e.target.checked)}
            aria-describedby={errors.declaration ? 'declaration-error' : undefined}
            aria-invalid={errors.declaration ? true : undefined}
          />
          <span>
            I confirm these details are correct and that my registration with the council is current. I understand
            MediVault verifies them before my practice is activated.
          </span>
        </label>
        {errors.declaration && (
          <p id="declaration-error" role="alert" className="text-sm text-red-700">
            {errors.declaration}
          </p>
        )}
      </div>

      {failure && (
        <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">
          {failure}
        </p>
      )}
      <Button type="submit" loading={saving} className="w-full">
        Apply for verification
      </Button>
    </form>
  );
}
