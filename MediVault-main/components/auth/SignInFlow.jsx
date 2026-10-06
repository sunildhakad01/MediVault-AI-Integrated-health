import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useAuth } from '../../context/AuthContext';

// Every sign-in stage the API can ask for (brief §3.3):
// credentials → [OTP for a new patient device] → [TOTP, or TOTP enrolment +
// recovery codes] → done. Used by the login pages and the re-auth modal.

const input =
  'w-full border border-gray-300 rounded-xl px-4 py-3 text-gray-900 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500';
const primary =
  'w-full bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-600 hover:to-teal-600 disabled:opacity-50 disabled:cursor-not-allowed text-white font-semibold py-3 rounded-xl transition-all shadow-md';

const errorText = (err) => err?.response?.data?.error?.message || err?.response?.data?.message || 'Something went wrong. Please try again.';

export default function SignInFlow({ mode = 'patient', initialIdentifier = '', lockIdentifier = false, initialStage = 'credentials', onDone }) {
  const auth = useAuth();
  const staff = mode === 'staff';
  const [stage, setStage] = useState(initialStage);
  const [identifier, setIdentifier] = useState(initialIdentifier);
  const [secret, setSecret] = useState('');
  const [code, setCode] = useState('');
  const [useRecovery, setUseRecovery] = useState(false);
  const [otp, setOtp] = useState(null); // { otpHandle, sentTo }
  const [enrolment, setEnrolment] = useState(null); // { secret, qr }
  const [recoveryCodes, setRecoveryCodes] = useState(null);
  const [saved, setSaved] = useState(false);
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
        return data.recoveryCodes ? (setRecoveryCodes(data.recoveryCodes), setStage('recovery')) : onDone?.();
      case 'OTP_REQUIRED':
        setOtp({ otpHandle: data.otpHandle, sentTo: data.sentTo });
        return setStage('otp');
      case 'MFA_REQUIRED':
        return setStage('mfa');
      case 'MFA_ENROLLMENT_REQUIRED':
        return setStage('enrol');
      case 'PIN_RESET_REQUIRED':
        return setStage('pin-reset');
      case 'PASSWORD_SETUP_REQUIRED':
        return setStage('password-setup');
      default:
        return setError('Unexpected response from the server.');
    }
  };

  useEffect(() => {
    if (stage !== 'enrol') return undefined;
    let cancelled = false;
    auth
      .enrollTotp()
      .then(async (data) => {
        // Only TOTP enrolment needs the QR encoder: loaded then (Phase 8.10).
        const { default: QRCode } = await import('qrcode');
        const qr = await QRCode.toDataURL(data.otpauthUri, { margin: 1, width: 200 });
        if (!cancelled) setEnrolment({ secret: data.secret, qr });
      })
      .catch((err) => {
        if (!cancelled) setError(errorText(err));
      });
    return () => {
      cancelled = true;
    };
  }, [stage, auth]);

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
            This device is new for your account. Enter the 6-digit code sent to <strong>{otp?.sentTo}</strong>.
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

      {stage === 'mfa' && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            run(async () => route(await auth.verifyMfa(useRecovery ? { recoveryCode: code } : { code })));
          }}
          className="space-y-4"
        >
          <p className="text-sm text-gray-600">
            {useRecovery ? 'Enter one of your recovery codes.' : 'Enter the 6-digit code from your authenticator app.'}
          </p>
          {useRecovery ? (
            <input className={input} value={code} onChange={(e) => setCode(e.target.value.toUpperCase().slice(0, 20))} placeholder="XXXXX-XXXXX" />
          ) : (
            codeInput
          )}
          <button type="submit" className={primary} disabled={busy || code.length < 6}>
            {busy ? 'Checking…' : 'Verify'}
          </button>
          <button
            type="button"
            className="w-full text-sm text-emerald-700 hover:underline"
            onClick={() => {
              setUseRecovery(!useRecovery);
              setCode('');
            }}
          >
            {useRecovery ? 'Use the authenticator app instead' : 'Use a recovery code'}
          </button>
        </form>
      )}

      {stage === 'enrol' && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            run(async () => route(await auth.confirmTotp(code)));
          }}
          className="space-y-4"
        >
          <p className="text-sm text-gray-600">
            Two-step verification is required for your role. Scan this code with an authenticator app (Google Authenticator, Microsoft
            Authenticator, Aegis…), then enter the 6-digit code it shows.
          </p>
          {enrolment ? (
            <div className="flex flex-col items-center gap-2">
              {/* eslint-disable-next-line @next/next/no-img-element -- generated data: URL, never fetched */}
              <img src={enrolment.qr} alt="Authenticator QR code" width={200} height={200} />
              <p className="text-xs text-gray-500">
                Can&apos;t scan? Enter this key: <code className="font-mono break-all">{enrolment.secret}</code>
              </p>
            </div>
          ) : (
            <p className="text-sm text-gray-500">Preparing…</p>
          )}
          {codeInput}
          <button type="submit" className={primary} disabled={busy || !enrolment || code.length !== 6}>
            {busy ? 'Checking…' : 'Turn on two-step verification'}
          </button>
        </form>
      )}

      {stage === 'recovery' && (
        <div className="space-y-4">
          <p className="text-sm text-gray-700">
            Save these recovery codes somewhere safe and offline. Each one works once if you lose your phone. They will not be shown again.
          </p>
          <ul className="grid grid-cols-2 gap-2 font-mono text-sm bg-gray-50 border border-gray-200 rounded-xl p-4">
            {recoveryCodes?.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
          <label className="flex items-center gap-2 text-sm text-gray-700">
            <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />I have saved my recovery codes
          </label>
          <button type="button" className={primary} disabled={!saved} onClick={() => onDone?.()}>
            Continue
          </button>
        </div>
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
          <p>Staff accounts now sign in with a password and an authenticator app. Set your password using the code we email to you.</p>
          <Link href="/forgot-password" className={`${primary} block text-center`}>
            Set my password
          </Link>
        </div>
      )}
    </div>
  );
}
