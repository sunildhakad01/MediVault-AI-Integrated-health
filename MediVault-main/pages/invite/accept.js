import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import apiClient from '../../utils/api';
import AuthShell from '../../components/auth/AuthShell';
import SignInFlow from '../../components/auth/SignInFlow';
import { homeFor, useAuth } from '../../context/AuthContext';

// Invitation link: /invite/accept#token=… — the token travels in the URL
// fragment (never sent to a server log or Referer), is removed from the address
// bar on load and only kept in memory.

const input =
  'w-full border border-gray-300 rounded-xl px-4 py-3 text-gray-900 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500';
const primary =
  'w-full bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-600 hover:to-teal-600 disabled:opacity-50 disabled:cursor-not-allowed text-white font-semibold py-3 rounded-xl shadow-md';
const errorText = (err) => err?.response?.data?.error?.message || err?.response?.data?.message || 'Something went wrong. Please try again.';
const roleLabel = (r) => String(r || '').replace(/_/g, ' ');

export default function AcceptInvitePage() {
  const router = useRouter();
  const { user, refresh } = useAuth();
  const [token, setToken] = useState('');
  const [invite, setInvite] = useState(null);
  const [stage, setStage] = useState('loading');
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const t = new URLSearchParams(window.location.hash.slice(1)).get('token') || '';
    window.history.replaceState(null, '', window.location.pathname);
    const lookup = t ? apiClient.post('/v1/invites/lookup', { token: t }) : Promise.reject(new Error('no invitation token'));
    lookup
      .then((res) => {
        const data = res.data.data;
        const [first, ...rest] = (data.fullName || '').split(' ');
        setToken(t);
        setInvite(data);
        setFirstName(first || '');
        setLastName(rest.join(' '));
        setStage(data.existingAccount ? 'existing' : 'form');
      })
      .catch(() => setStage('invalid'));
  }, []);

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

  const finish = async () => {
    const me = await refresh();
    if (me?.user) router.push(homeFor(me.user.role));
  };

  return (
    <AuthShell title="Accept invitation" heading="Join MediVault" subtitle={invite ? `${roleLabel(invite.role)}${invite.hospital ? ` · ${invite.hospital.name}` : ''}` : undefined}>
      {error && (
        <p role="alert" className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-xl px-4 py-2 mb-4">
          {error}
        </p>
      )}

      {stage === 'loading' && <p className="text-sm text-gray-500 text-center">Checking your invitation…</p>}

      {stage === 'invalid' && (
        <div className="space-y-4 text-sm text-gray-700">
          <p>This invitation link is invalid, already used or expired (links are valid for 72 hours). Ask your administrator to send a new one.</p>
          <Link href="/login?as=staff" className={`${primary} block text-center`}>
            Go to sign in
          </Link>
        </div>
      )}

      {stage === 'form' && (
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            // eslint-disable-next-line security/detect-possible-timing-attacks -- two values the user just typed, compared in their own browser
            if (password !== again) {
              setError('The passwords do not match.');
              return;
            }
            run(async () => {
              const res = await apiClient.post('/v1/invites/accept', { token, password, firstName: firstName.trim(), lastName: lastName.trim() });
              setPassword('');
              setAgain('');
              if (res.data.data.next === 'DONE') await finish();
              else setStage('mfa');
            });
          }}
        >
          <p className="text-sm text-gray-600">
            Account email: <strong>{invite.email}</strong>
          </p>
          <div className="grid grid-cols-2 gap-3">
            <input className={input} aria-label="First name" placeholder="First name" value={firstName} onChange={(e) => setFirstName(e.target.value)} />
            <input className={input} aria-label="Last name" placeholder="Last name" value={lastName} onChange={(e) => setLastName(e.target.value)} />
          </div>
          <p className="text-sm text-gray-600">Choose a password of at least 10 characters. Common or previously leaked passwords are refused.</p>
          <input className={input} type="password" autoComplete="new-password" aria-label="Password" placeholder="Password" value={password} onChange={(e) => setPassword(e.target.value)} />
          <input className={input} type="password" autoComplete="new-password" aria-label="Repeat password" placeholder="Repeat password" value={again} onChange={(e) => setAgain(e.target.value)} />
          <button type="submit" className={primary} disabled={busy || password.length < 10 || !firstName.trim()}>
            {busy ? 'Creating account…' : 'Create my account'}
          </button>
        </form>
      )}

      {stage === 'mfa' && <SignInFlow mode="staff" initialStage="enrol" onDone={finish} />}

      {stage === 'existing' && !user && (
        <div className="space-y-4 text-sm text-gray-700">
          <p>
            <strong>{invite.email}</strong> already has a MediVault account. Sign in with it to accept this invitation.
          </p>
          <SignInFlow mode="staff" initialIdentifier={invite.email} lockIdentifier onDone={() => refresh()} />
        </div>
      )}

      {stage === 'existing' && user && (
        <div className="space-y-4 text-sm text-gray-700">
          <p>
            Signed in as <strong>{user.email}</strong>. Accept the invitation to add {invite.hospital?.name || 'this hospital'} to your account.
          </p>
          <button
            type="button"
            className={primary}
            disabled={busy}
            onClick={() =>
              run(async () => {
                await apiClient.post('/v1/invites/accept-existing', { token });
                await finish();
              })
            }
          >
            {busy ? 'Accepting…' : 'Accept invitation'}
          </button>
        </div>
      )}
    </AuthShell>
  );
}
