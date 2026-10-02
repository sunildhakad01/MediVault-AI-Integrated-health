import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import apiClient from '../../utils/api';
import { useAuth } from '../../context/AuthContext';

// Account security for every role: change password/PIN, recovery codes,
// signed-in sessions. Sensitive actions trigger the step-up prompt
// automatically (403 STEP_UP_REQUIRED → AuthPrompts → retry).

const input =
  'w-full border border-gray-300 rounded-xl px-3 py-2 text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-emerald-500';
const button = 'px-4 py-2 rounded-xl text-sm font-medium bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50';
const ghost = 'px-4 py-2 rounded-xl text-sm font-medium border border-gray-300 text-gray-700 hover:bg-gray-50 disabled:opacity-50';
const errorText = (err) => err?.response?.data?.error?.message || err?.response?.data?.message || 'Something went wrong';

export default function SecuritySettings() {
  const { user, me } = useAuth();
  const staff = user && user.role !== 'patient';
  const [secret, setSecret] = useState('');
  const [again, setAgain] = useState('');
  const [codes, setCodes] = useState(null);
  const [sessions, setSessions] = useState([]);
  const [busy, setBusy] = useState('');

  const [sessionsVersion, setSessionsVersion] = useState(0);
  const loadSessions = useCallback(() => setSessionsVersion((v) => v + 1), []);
  useEffect(() => {
    let alive = true;
    apiClient
      .get('/v1/auth/sessions')
      .then((res) => {
        if (alive) setSessions(res.data.data || []);
      })
      .catch((err) => toast.error(errorText(err)));
    return () => {
      alive = false;
    };
  }, [sessionsVersion]);

  const act = async (name, fn) => {
    setBusy(name);
    try {
      await fn();
    } catch (err) {
      toast.error(errorText(err));
    } finally {
      setBusy('');
    }
  };

  if (!user) return null;

  return (
    <div className="space-y-6">
      <section className="space-y-3">
        <h3 className="font-semibold text-gray-800">{staff ? 'Change password' : 'Change PIN'}</h3>
        <p className="text-sm text-gray-500">
          {staff ? 'At least 10 characters; common or leaked passwords are refused.' : '6 digits, no repeated digits or sequences.'} You will be
          asked to confirm your identity first. Your other sessions are signed out.
        </p>
        <div className="grid sm:grid-cols-2 gap-3">
          {[
            [secret, setSecret, staff ? 'New password' : 'New PIN'],
            [again, setAgain, staff ? 'Repeat password' : 'Repeat PIN'],
          ].map(([value, set, label]) => (
            <input
              key={label}
              type="password"
              autoComplete="new-password"
              aria-label={label}
              placeholder={label}
              inputMode={staff ? undefined : 'numeric'}
              className={input}
              value={value}
              onChange={(e) => set(staff ? e.target.value : e.target.value.replace(/\D/g, '').slice(0, 6))}
            />
          ))}
        </div>
        <button
          type="button"
          className={button}
          disabled={busy === 'secret' || (staff ? secret.length < 10 : secret.length !== 6) || secret !== again}
          onClick={() =>
            act('secret', async () => {
              await apiClient.post('/v1/auth/secret/change', { secret });
              setSecret('');
              setAgain('');
              toast.success(staff ? 'Password changed' : 'PIN changed');
              await loadSessions();
            })
          }
        >
          {busy === 'secret' ? 'Saving…' : 'Save'}
        </button>
      </section>

      {me?.mfa?.enrolled && (
        <section className="space-y-3">
          <h3 className="font-semibold text-gray-800">Recovery codes</h3>
          <p className="text-sm text-gray-500">Generating new codes invalidates all the old ones.</p>
          {codes ? (
            <ul className="grid grid-cols-2 gap-2 font-mono text-sm bg-gray-50 border rounded-xl p-3">
              {codes.map((c) => (
                <li key={c}>{c}</li>
              ))}
            </ul>
          ) : (
            <button
              type="button"
              className={ghost}
              disabled={busy === 'codes'}
              onClick={() => act('codes', async () => setCodes((await apiClient.post('/v1/auth/mfa/recovery-codes', {})).data.data.recoveryCodes))}
            >
              Generate new recovery codes
            </button>
          )}
        </section>
      )}

      <section className="space-y-3">
        <h3 className="font-semibold text-gray-800">Where you&apos;re signed in</h3>
        <ul className="divide-y border rounded-xl">
          {sessions.map((s) => (
            <li key={s.id} className="flex items-center justify-between px-3 py-2 text-sm">
              <span className="text-gray-700 truncate">
                {s.device || 'Unknown device'}
                {s.current && <span className="ml-2 text-emerald-700 font-medium">(this device)</span>}
              </span>
              <span className="text-gray-500 whitespace-nowrap ml-3">{new Date(s.lastSeenAt).toLocaleString('en-IN')}</span>
            </li>
          ))}
        </ul>
        <button
          type="button"
          className={ghost}
          disabled={busy === 'others' || sessions.length < 2}
          onClick={() =>
            act('others', async () => {
              const n = (await apiClient.post('/v1/auth/sessions/revoke-others', {})).data.data.revoked;
              toast.success(`Signed out ${n} other session${n === 1 ? '' : 's'}`);
              await loadSessions();
            })
          }
        >
          Sign out everywhere else
        </button>
      </section>
    </div>
  );
}
