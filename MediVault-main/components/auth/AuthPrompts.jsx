import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import { authEvents } from '../../utils/authEvents';
import { useAuth } from '../../context/AuthContext';
import dynamic from 'next/dynamic';

// Shown only when a session must be renewed: loaded then (Phase 8.10).
const SignInFlow = dynamic(() => import('./SignInFlow'), { ssr: false });

// Session prompts that keep the current page mounted (brief §3.3, F-FE-6):
//  • idle lock  — staff workstations lock after 5 min without activity; the page
//                 stays underneath an opaque overlay and is back after the PIN
//  • re-auth    — an expired session is renewed in place, same account only
//  • step-up    — sensitive actions ask for the password/PIN (+ TOTP) again
//  • session PIN — staff are asked once per page load to set their unlock PIN

const input =
  'w-full border border-gray-300 rounded-xl px-4 py-3 text-gray-900 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-emerald-500';
const primary =
  'w-full bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-600 hover:to-teal-600 disabled:opacity-50 text-white font-semibold py-3 rounded-xl shadow-md';
const errorText = (err) => err?.response?.data?.error?.message || err?.response?.data?.message || 'Something went wrong. Please try again.';
const ACTIVITY_EVENTS = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart', 'scroll'];
const HEARTBEAT_MS = 30_000;

function Modal({ title, children, opaque = false, labelledBy = 'mv-auth-modal-title' }) {
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={labelledBy}
      className={`fixed inset-0 z-[1000] flex items-center justify-center p-4 ${opaque ? 'bg-slate-900' : 'bg-black/50 backdrop-blur-sm'}`}
    >
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md p-6">
        <h2 id={labelledBy} className="text-lg font-semibold text-gray-800 mb-4">
          {title}
        </h2>
        {children}
      </div>
    </div>
  );
}

export default function AuthPrompts() {
  const router = useRouter();
  const { me, user, lastUser, refresh, logout, unlock, stepUp, setSessionPin } = useAuth();
  const [prompt, setPrompt] = useState(null); // { kind, resolve }
  const [secret, setSecret] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [pinNudgeDismissed, setPinNudgeDismissed] = useState(false);
  const lastActivity = useRef(0);
  const lastBeat = useRef(0);
  const knownUser = useRef(null);
  useEffect(() => {
    knownUser.current = lastUser;
  }, [lastUser]);
  const staff = !!lastUser && lastUser.role !== 'patient';
  const lockAfterMs = me?.session?.lockAfterMs ?? null;

  const open = useCallback(
    (kind) =>
      new Promise((resolve) => {
        setSecret('');
        setCode('');
        setError('');
        setPrompt((current) => {
          // A lock already showing also satisfies a re-auth for the same session.
          if (current) current.resolve(false);
          return { kind, resolve };
        });
      }),
    [],
  );

  const close = (result) => {
    prompt?.resolve(result);
    setPrompt(null);
    setSecret('');
    setCode('');
    setError('');
  };

  // API client → prompts (single-flight is handled in authEvents).
  useEffect(() => authEvents.setHandler((kind) => (knownUser.current ? open(kind === 'reauth' ? 'reauth' : kind) : Promise.resolve(false))), [open]);

  // Activity tracking, idle lock and heartbeat.
  useEffect(() => {
    if (!user) return undefined;
    lastActivity.current = Date.now();
    lastBeat.current = Date.now();
    const mark = () => {
      lastActivity.current = Date.now();
    };
    ACTIVITY_EVENTS.forEach((e) => window.addEventListener(e, mark, { passive: true }));
    const timer = setInterval(async () => {
      const now = Date.now();
      if (lockAfterMs && !prompt && now - lastActivity.current >= lockAfterMs) {
        open('unlock');
        return;
      }
      if (now - lastBeat.current < HEARTBEAT_MS) return;
      lastBeat.current = now;
      // Real activity keeps the server session alive; idle polling never does.
      const active = now - lastActivity.current < HEARTBEAT_MS;
      try {
        const data = await refresh({ background: !active });
        if (!data && knownUser.current && !prompt) open('reauth');
        else if (data?.session?.locked && !prompt) open('unlock');
      } catch (err) {
        console.warn('Session heartbeat failed:', err.message);
      }
    }, 5_000);
    return () => {
      ACTIVITY_EVENTS.forEach((e) => window.removeEventListener(e, mark));
      clearInterval(timer);
    };
  }, [user, lockAfterMs, prompt, open, refresh]);

  const submit = async (fn) => {
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (err) {
      setError(errorText(err));
      if (err?.response?.status === 401 && prompt?.kind === 'unlock') {
        // too many wrong PINs: the server ended the session
        close(false);
        await logout();
      }
    } finally {
      setBusy(false);
    }
  };

  const signOut = async () => {
    close(false);
    await logout();
  };

  if (prompt?.kind === 'unlock') {
    return (
      <Modal title="Session locked" opaque>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            submit(async () => {
              await unlock(secret);
              lastActivity.current = Date.now();
              close(true);
            });
          }}
        >
          <p className="text-sm text-gray-600">
            Locked after inactivity. Enter your {me?.needsSessionPin ? 'password' : '6-digit session PIN'} to continue where you left off.
          </p>
          {error && <p className="text-sm text-red-700">{error}</p>}
          <input
            type="password"
            className={input}
            aria-label={me?.needsSessionPin ? 'Password' : 'Session PIN'}
            inputMode={me?.needsSessionPin ? undefined : 'numeric'}
            autoComplete="current-password"
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
          />
          <button type="submit" className={primary} disabled={busy || !secret}>
            {busy ? 'Unlocking…' : 'Unlock'}
          </button>
          <button type="button" className="w-full text-sm text-gray-600 hover:underline" onClick={signOut}>
            Not you? Sign out
          </button>
        </form>
      </Modal>
    );
  }

  if (prompt?.kind === 'reauth' && lastUser) {
    return (
      <Modal title="Your session has expired">
        <p className="text-sm text-gray-600 mb-4">Sign in again to continue. Your unsaved work on this page is kept.</p>
        <SignInFlow
          mode={staff ? 'staff' : 'patient'}
          initialIdentifier={lastUser.identifier}
          lockIdentifier
          onDone={async () => {
            const data = await refresh();
            const vault = await import('../../lib/offline/vault');
            if (data?.user?.userId !== lastUser.userId) {
              // Never show one person's page (or their device drafts) to another account.
              await vault.wipeOfflineData();
              close(false);
              window.location.assign('/');
              return;
            }
            // Same person, new session: re-encrypt this device's drafts under the new key.
            await vault.rekeyForNewSession().catch((err) => console.warn('Could not carry drafts over:', err.message));
            close(true);
          }}
        />
        <button type="button" className="w-full text-sm text-gray-600 hover:underline mt-3" onClick={signOut}>
          Sign out instead
        </button>
      </Modal>
    );
  }

  if (prompt?.kind === 'step-up') {
    const needsCode = !!me?.mfa?.enrolled;
    return (
      <Modal title="Confirm it's you">
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            submit(async () => {
              const factor = !needsCode ? {} : code.length === 6 && /^\d+$/.test(code) ? { code } : { recoveryCode: code };
              await stepUp(secret, factor);
              close(true);
            });
          }}
        >
          <p className="text-sm text-gray-600">This action needs a fresh confirmation (valid for 5 minutes).</p>
          {error && <p className="text-sm text-red-700">{error}</p>}
          <input
            type="password"
            className={input}
            aria-label={staff ? 'Password' : 'PIN'}
            placeholder={staff ? 'Password' : 'PIN'}
            autoComplete="current-password"
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
          />
          {needsCode && (
            <input
              className={input}
              aria-label="Authenticator code or recovery code"
              placeholder="Authenticator code (or a recovery code)"
              autoComplete="one-time-code"
              value={code}
              onChange={(e) => setCode(e.target.value.trim().slice(0, 20))}
            />
          )}
          <button type="submit" className={primary} disabled={busy || !secret || (needsCode && code.length < 6)}>
            {busy ? 'Checking…' : 'Confirm'}
          </button>
          <button type="button" className="w-full text-sm text-gray-600 hover:underline" onClick={() => close(false)}>
            Cancel
          </button>
        </form>
      </Modal>
    );
  }

  // Never over the sign-in pages: recovery codes must be acknowledged first.
  const onAuthPage = /^\/(login|admin\/login|hospital\/login|invite\/|register|forgot-)/.test(router.pathname);
  if (user && me?.needsSessionPin && !pinNudgeDismissed && !onAuthPage) {
    return (
      <Modal title="Set your session PIN">
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            submit(async () => {
              await setSessionPin(secret);
              setSecret('');
            });
          }}
        >
          <p className="text-sm text-gray-600">
            Shared workstations lock after 5 minutes of inactivity. A 6-digit session PIN unlocks them quickly without your full password.
          </p>
          {error && <p className="text-sm text-red-700">{error}</p>}
          <input
            type="password"
            inputMode="numeric"
            className={`${input} tracking-widest text-xl`}
            aria-label="Session PIN"
            autoComplete="new-password"
            value={secret}
            onChange={(e) => setSecret(e.target.value.replace(/\D/g, '').slice(0, 6))}
          />
          <button type="submit" className={primary} disabled={busy || secret.length !== 6}>
            {busy ? 'Saving…' : 'Set session PIN'}
          </button>
          <button type="button" className="w-full text-sm text-gray-600 hover:underline" onClick={() => setPinNudgeDismissed(true)}>
            Later (I&apos;ll unlock with my password)
          </button>
        </form>
      </Modal>
    );
  }

  return null;
}
