import { useState } from 'react';
import Link from 'next/link';
import { useAuth } from '../../context/AuthContext';

// PIN reset (patients) and password reset / first password (staff):
// identifier → code sent to the registered contact → new secret. The answer to
// the first step is the same whether or not the account exists.

const input =
  'w-full border border-gray-300 rounded-xl px-4 py-3 text-gray-900 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500';
const primary =
  'w-full bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-600 hover:to-teal-600 disabled:opacity-50 disabled:cursor-not-allowed text-white font-semibold py-3 rounded-xl shadow-md';
const errorText = (err) => err?.response?.data?.error?.message || err?.response?.data?.message || 'Something went wrong. Please try again.';

export default function ResetFlow({ kind }) {
  const auth = useAuth();
  const isPin = kind === 'pin';
  const flow = isPin ? auth.pinReset : auth.passwordReset;
  const [stage, setStage] = useState('identify');
  const [identifier, setIdentifier] = useState('');
  const [handle, setHandle] = useState('');
  const [code, setCode] = useState('');
  const [ticket, setTicket] = useState('');
  const [secret, setSecret] = useState('');
  const [confirm, setConfirm] = useState('');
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

  return (
    <div className="space-y-4">
      {error && (
        <p role="alert" className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-xl px-4 py-2">
          {error}
        </p>
      )}

      {stage === 'identify' && (
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            run(async () => {
              const data = await flow.initiate(identifier.trim());
              setHandle(data.otpHandle);
              setStage('code');
            });
          }}
        >
          <label className="block text-sm font-medium text-gray-700" htmlFor="mv-reset-id">
            {isPin ? 'Email / Phone / MediVault ID' : 'Work email'}
          </label>
          <input id="mv-reset-id" className={input} value={identifier} onChange={(e) => setIdentifier(e.target.value)} />
          <button type="submit" className={primary} disabled={busy || identifier.trim().length < 3}>
            {busy ? 'Sending…' : 'Send code'}
          </button>
        </form>
      )}

      {stage === 'code' && (
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            run(async () => {
              const data = await flow.verify(handle, code);
              setTicket(data.ticket);
              setStage('secret');
            });
          }}
        >
          <p className="text-sm text-gray-600">If an account matches, we sent a 6-digit code to its registered {isPin ? 'phone or email' : 'email'}.</p>
          <input
            className={`${input} tracking-[0.5em] text-center text-xl`}
            inputMode="numeric"
            autoComplete="one-time-code"
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
          />
          <button type="submit" className={primary} disabled={busy || code.length !== 6}>
            {busy ? 'Checking…' : 'Verify code'}
          </button>
        </form>
      )}

      {stage === 'secret' && (
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            // eslint-disable-next-line security/detect-possible-timing-attacks -- two values the user just typed, compared in their own browser
            if (secret !== confirm) {
              setError(isPin ? 'The PINs do not match.' : 'The passwords do not match.');
              return;
            }
            run(async () => {
              await flow.complete(isPin ? { ticket, pin: secret } : { ticket, password: secret });
              setStage('done');
            });
          }}
        >
          <p className="text-sm text-gray-600">
            {isPin
              ? 'Choose a 6-digit PIN. Avoid repeated digits (111111) and sequences (123456).'
              : 'Choose a password of at least 10 characters. Common or previously leaked passwords are refused.'}
          </p>
          {[
            [secret, setSecret, isPin ? 'New PIN' : 'New password'],
            [confirm, setConfirm, isPin ? 'Repeat PIN' : 'Repeat password'],
          ].map(([value, set, label]) => (
            <input
              key={label}
              type="password"
              aria-label={label}
              placeholder={label}
              className={`${input} ${isPin ? 'tracking-widest text-xl' : ''}`}
              inputMode={isPin ? 'numeric' : undefined}
              autoComplete="new-password"
              value={value}
              onChange={(e) => set(isPin ? e.target.value.replace(/\D/g, '').slice(0, 6) : e.target.value)}
            />
          ))}
          <button type="submit" className={primary} disabled={busy || (isPin ? secret.length !== 6 : secret.length < 10)}>
            {busy ? 'Saving…' : isPin ? 'Set PIN' : 'Set password'}
          </button>
        </form>
      )}

      {stage === 'done' && (
        <div className="space-y-4 text-sm text-gray-700">
          <p>{isPin ? 'Your PIN has been changed.' : 'Your password has been set.'} All your other sessions were signed out.</p>
          <Link href={isPin ? '/login' : '/login?as=staff'} className={`${primary} block text-center`}>
            Sign in
          </Link>
        </div>
      )}
    </div>
  );
}
