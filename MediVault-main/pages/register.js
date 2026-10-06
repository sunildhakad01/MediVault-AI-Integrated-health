import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import AuthShell from '../components/auth/AuthShell';
import { useAuth } from '../context/AuthContext';

// Public registration creates patient accounts only (B-01). Doctors, staff and
// administrators are invited by their hospital or by a platform administrator.

const input =
  'w-full border border-gray-300 rounded-xl px-4 py-3 text-gray-900 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500';
const primary =
  'w-full bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-600 hover:to-teal-600 disabled:opacity-50 disabled:cursor-not-allowed text-white font-semibold py-3 rounded-xl shadow-md';
const errorText = (err) => err?.response?.data?.error?.message || err?.response?.data?.message || 'Something went wrong. Please try again.';

export default function RegisterPage() {
  const router = useRouter();
  // Old links (/register?role=doctor) lead to the invitation explanation, not patient sign-up.
  const role = router.isReady ? router.query.role : undefined;
  useEffect(() => {
    if (role && role !== 'patient') router.replace('/register/doctor');
  }, [role, router]);
  const { initiateRegistration, verifyRegistration, completeRegistration } = useAuth();
  const [stage, setStage] = useState('contact');
  const [method, setMethod] = useState('mobile');
  const [contact, setContact] = useState('');
  const [otp, setOtp] = useState(null);
  const [code, setCode] = useState('');
  const [ticket, setTicket] = useState('');
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [pin, setPin] = useState('');
  const [pinAgain, setPinAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const run = async (fn) => {
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const digits = (v, n) => v.replace(/\D/g, '').slice(0, n);

  return (
    <AuthShell title="Register" heading="Create your patient account" subtitle="Step 1 of 3 — verify your phone or email">
      {error && (
        <p role="alert" className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-xl px-4 py-2 mb-4">
          {error}
        </p>
      )}

      {stage === 'contact' && (
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            run(async () => {
              const value = method === 'mobile' ? `+91${contact}` : contact.trim();
              setOtp(await initiateRegistration(method, value));
              setStage('otp');
            });
          }}
        >
          <div className="flex gap-2">
            {['mobile', 'email'].map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => {
                  setMethod(m);
                  setContact('');
                }}
                aria-pressed={method === m}
                className={`flex-1 py-2 rounded-xl border-2 text-sm font-medium ${method === m ? 'border-emerald-500 bg-emerald-50 text-emerald-700' : 'border-gray-300 text-gray-600'}`}
              >
                {m === 'mobile' ? 'Mobile number' : 'Email'}
              </button>
            ))}
          </div>
          {method === 'mobile' ? (
            <div className="flex">
              <span className="inline-flex items-center px-3 border border-r-0 border-gray-300 rounded-l-xl bg-gray-50 text-gray-600">+91</span>
              <input
                className={`${input} rounded-l-none`}
                inputMode="numeric"
                aria-label="Mobile number"
                value={contact}
                onChange={(e) => setContact(digits(e.target.value, 10))}
              />
            </div>
          ) : (
            <input className={input} type="email" aria-label="Email" value={contact} onChange={(e) => setContact(e.target.value)} />
          )}
          <button type="submit" className={primary} disabled={busy || (method === 'mobile' ? contact.length !== 10 : !contact.includes('@'))}>
            {busy ? 'Sending…' : 'Send verification code'}
          </button>
          <p className="text-center text-sm text-gray-500">
            Already registered?{' '}
            <Link href="/login" className="text-emerald-600 font-medium hover:underline">
              Sign in
            </Link>
          </p>
        </form>
      )}

      {stage === 'otp' && (
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            run(async () => {
              setTicket((await verifyRegistration(otp.otpHandle, code)).ticket);
              setStage('details');
            });
          }}
        >
          <p className="text-sm text-gray-600">
            Enter the 6-digit code sent to <strong>{otp?.sentTo}</strong>. It is valid for 5 minutes.
          </p>
          <input
            className={`${input} tracking-[0.5em] text-center text-xl`}
            inputMode="numeric"
            autoComplete="one-time-code"
            value={code}
            onChange={(e) => setCode(digits(e.target.value, 6))}
          />
          <button type="submit" className={primary} disabled={busy || code.length !== 6}>
            {busy ? 'Checking…' : 'Verify'}
          </button>
          <button type="button" className="w-full text-sm text-emerald-700 hover:underline" onClick={() => setStage('contact')}>
            Use a different number or email
          </button>
        </form>
      )}

      {stage === 'details' && (
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (pin !== pinAgain) {
              setError('The PINs do not match.');
              return;
            }
            run(async () => {
              await completeRegistration(ticket, pin, firstName.trim(), lastName.trim());
              router.push('/patient/register');
            });
          }}
        >
          <div className="grid grid-cols-2 gap-3">
            <input className={input} placeholder="First name" aria-label="First name" value={firstName} onChange={(e) => setFirstName(e.target.value)} />
            <input className={input} placeholder="Last name" aria-label="Last name" value={lastName} onChange={(e) => setLastName(e.target.value)} />
          </div>
          <p className="text-sm text-gray-600">Choose a 6-digit PIN. Repeated digits (111111) and sequences (123456) are not allowed.</p>
          {[
            [pin, setPin, 'PIN'],
            [pinAgain, setPinAgain, 'Repeat PIN'],
          ].map(([value, set, label]) => (
            <input
              key={label}
              type="password"
              inputMode="numeric"
              autoComplete="new-password"
              aria-label={label}
              placeholder={label}
              className={`${input} tracking-widest text-xl`}
              value={value}
              onChange={(e) => set(digits(e.target.value, 6))}
            />
          ))}
          <button type="submit" className={primary} disabled={busy || !firstName.trim() || pin.length !== 6}>
            {busy ? 'Creating account…' : 'Create account'}
          </button>
        </form>
      )}
    </AuthShell>
  );
}
