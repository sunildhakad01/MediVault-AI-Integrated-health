import Link from 'next/link';
import AuthShell from '../../components/auth/AuthShell';

// Two ways in for doctors (B-01; decision 2026-10-06):
// - at a hospital: the hospital administrator invites them, the invitation e-mail carries a
//   one-time link, and the hospital verifies the clinician's registration (brief §7.0.1);
// - practising on their own: they register their independent practice, which a MediVault
//   platform administrator verifies before it is active.
export default function DoctorRegisterInfoPage() {
  return (
    <AuthShell title="Doctor accounts" heading="Joining as a doctor" subtitle="Choose how you practise">
      <section aria-labelledby="own-practice" className="mb-6 rounded-xl border-2 border-emerald-200 p-4">
        <h2 id="own-practice" className="text-base font-semibold text-gray-900">
          I practise on my own
        </h2>
        <p className="mt-1 text-sm text-gray-800">
          Register yourself and your clinic. A MediVault administrator verifies your council registration before your
          practice goes live.
        </p>
        <Link
          href="/register/practice"
          className="mt-3 block w-full rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 py-3 text-center font-semibold text-white hover:from-emerald-700 hover:to-teal-700"
        >
          Register my independent practice
        </Link>
      </section>

      <h2 className="mb-2 text-base font-semibold text-gray-900">I work at a hospital</h2>
      <ol className="list-decimal space-y-3 pl-5 text-sm text-gray-800">
        <li>
          <strong>Ask your hospital&apos;s administrator for an invitation.</strong> They send it from the hospital dashboard (Doctor Management → Invite Doctor) to your
          e-mail address.
        </li>
        <li>
          <strong>Open the link in the invitation e-mail</strong> and set your password. The link works once and expires.
        </li>
        <li>
          <strong>Sign in as doctor &amp; hospital staff</strong> (a new device gets a code by e-mail), and complete your professional profile (qualification,
          registration number, specialty).
        </li>
        <li>Your hospital verifies your registration; your account is then active.</li>
      </ol>
      <div className="mt-6 space-y-3">
        <Link
          href="/login?as=staff"
          className="block w-full rounded-xl border-2 border-emerald-600 py-3 text-center font-semibold text-emerald-800 hover:bg-emerald-50"
        >
          I have been invited — sign in
        </Link>
        <Link
          href="/hospital/register"
          className="block w-full rounded-xl border-2 border-emerald-200 py-3 text-center font-semibold text-emerald-800 hover:border-emerald-400 hover:bg-emerald-50"
        >
          Register a hospital (for administrators)
        </Link>
        <p className="text-center text-sm text-gray-700">
          Looking for care?{' '}
          <Link href="/register" className="font-medium text-emerald-700 underline">
            Create a patient account
          </Link>
        </p>
      </div>
    </AuthShell>
  );
}
