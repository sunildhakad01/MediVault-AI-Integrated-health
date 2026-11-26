import { useState } from 'react';
import Link from 'next/link';
import { useAuth } from '../../context/AuthContext';

// Every sign-in stage the API can ask for: credentials → [a one-time code when this device is new
// for the account: staff by e-mail, patients by SMS or e-mail] → done (DECISIONS 2026-11-25).
// Used by the login pages and the re-auth modal.

const input =
  'w-full border border-gray-300 rounded-xl px-4 py-3 text-gray-900 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500';
const primary =
  'w-full bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-600 hover:to-teal-600 disabled:opacity-50 disabled:cursor-not-allowed text-white font-semibold py-3 rounded-xl transition-all shadow-md';

const errorText = (err) => err?.response?.data?.error?.message || err?.response?.data?.message || 'Something went wrong. Please try again.';

export default function SignInFlow({ mode = 'patient', initialIdentifier = '', lockIdentifier = false, onDone }) {
  const auth = useAuth();
  const staff = mode === 'staff';
  const [stage, setStage] = useState('credentials');
  const [identifier, setIdentifier] = useState(initialIdentifier);
  const [secret, setSecret] = useState('');
  const [code, setCode] = useState('');
  const [otp, setOtp] = useState(null); // { otpHandle, sentTo }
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

  const route = (data) => {
    setCode('');
    switch (data?.next) {
      case 'DONE':
        return onDone?.();
      case 'OTP_REQUIRED':
        setOtp({ otpHandle: data.otpHandle, sentTo: data.sentTo });
        return setStage('otp');
      case 'PIN_RESET_REQUIRED':
        return setStage('pin-reset');
      case 'PASSWORD_SETUP_REQUIRED':
        return setStage('password-setup');
      default:
        return setError('Unexpected response from the server.');
    }
  };

  const submitCredentials = (e) => {
    e.preventDefault();
    run(async () => {
      const data = await auth.login(identifier.trim(), secret);
      setSecret('');
      route(data);
    });
  };

  const codeInput = (
    <input
      className={`${input} tracking-[0.5em] text-center text-xl`}
      aria-label="One-time code"
      inputMode="numeric"
      autoComplete="one-time-code"
      maxLength={6}
      value={code}
      onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
      placeholder="••••••"
    />
  );

  return (
    <div className="space-y-4">
      {error && (
        <p role="alert" className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-xl px-4 py-2">
          {error}
        </p>
      )}

      {stage === 'credentials' && (
        <form onSubmit={submitCredentials} className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1.5" htmlFor="mv-identifier">
              {staff ? 'Work email' : 'Email / Phone / MediVault ID'}
            </label>
            <input
              id="mv-identifier"
              className={input}
              value={identifier}
              onChange={(e) => setIdentifier(e.target.value)}
              readOnly={lockIdentifier}
              autoComplete="username"
              placeholder={staff ? 'name@hospital.in' : 'user@email.com or MV-IND-XXXXXX'}
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1.5" htmlFor="mv-secret">
              {staff ? 'Password' : '6-digit PIN'}
            </label>
            <input
              id="mv-secret"
              type="password"
              className={`${input} ${staff ? '' : 'tracking-widest text-xl'}`}
              value={secret}
              onChange={(e) => setSecret(staff ? e.target.value : e.target.value.replace(/\D/g, '').slice(0, 6))}
              inputMode={staff ? undefined : 'numeric'}
              autoComplete="current-password"
            />
          </div>
          <div className="text-right">
            <Link href={staff ? '/forgot-password' : '/forgot-pin'} className="text-sm text-emerald-600 hover:underline font-medium">
              {staff ? 'Forgot password?' : 'Forgot PIN?'}
            </Link>
          </div>
          <button type="submit" className={primary} disabled={busy || !identifier.trim() || (staff ? secret.length < 1 : secret.length < 4)}>
            {busy ? 'Signing in…' : 'Sign in'}
          </button>
        </form>
      )}

      {stage === 'otp' && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            run(async () => route(await auth.verifyLoginOtp(otp.otpHandle, code)));
          }}
          className="space-y-4"
        >
          <p className="text-sm text-gray-600">
            This device is new for your account. Enter the 6-digit code sent to <strong>{otp?.sentTo}</strong>. It is valid for 5
            minutes.
          </p>
          {codeInput}
          <button type="submit" className={primary} disabled={busy || code.length !== 6}>
            {busy ? 'Checking…' : 'Verify'}
          </button>
          <button type="button" className="w-full text-sm text-emerald-700 hover:underline" onClick={() => setStage('credentials')}>
            Start again
          </button>
        </form>
      )}

      {stage === 'pin-reset' && (
        <div className="space-y-3 text-sm text-gray-700">
          <p>For your security, MediVault now uses 6-digit PINs. Please set a new PIN — we will send a code to your registered contact.</p>
          <Link href="/forgot-pin" className={`${primary} block text-center`}>
            Set a new PIN
          </Link>
        </div>
      )}

      {stage === 'password-setup' && (
        <div className="space-y-3 text-sm text-gray-700">
          <p>Staff accounts now sign in with a password. Set your password using the code we email to you.</p>
          <Link href="/forgot-password" className={`${primary} block text-center`}>
            Set my password
          </Link>
        </div>
      )}
    </div>
  );
}
