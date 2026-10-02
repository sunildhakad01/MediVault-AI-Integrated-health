import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { FiShield } from 'react-icons/fi';
import AuthShell from '../components/auth/AuthShell';
import SignInFlow from '../components/auth/SignInFlow';
import { homeFor, useAuth } from '../context/AuthContext';

export default function LoginPage() {
  const router = useRouter();
  const { refresh } = useAuth();
  const [mode, setMode] = useState(router.query.as === 'staff' ? 'staff' : 'patient');

  const done = async () => {
    const me = await refresh();
    if (me?.user) router.push(homeFor(me.user.role));
  };

  const tab = (value, label) => (
    <button
      type="button"
      onClick={() => setMode(value)}
      className={`flex-1 py-2 text-sm font-medium rounded-lg ${mode === value ? 'bg-white shadow text-emerald-700' : 'text-gray-600'}`}
      aria-pressed={mode === value}
    >
      {label}
    </button>
  );

  return (
    <AuthShell
      title="Sign In"
      heading="Sign in to MediVault"
      aside={
        <Link
          href="/admin/login"
          className="flex items-center gap-2 px-4 py-2 bg-white bg-opacity-10 hover:bg-opacity-20 border border-white border-opacity-30 text-white text-sm font-medium rounded-xl"
        >
          <FiShield className="h-4 w-4" />
          Admin Portal
        </Link>
      }
    >
      <div className="flex gap-1 bg-gray-100 p-1 rounded-xl mb-6">
        {tab('patient', 'Patient')}
        {tab('staff', 'Doctor & hospital staff')}
      </div>
      <SignInFlow key={mode} mode={mode} onDone={done} />
      {mode === 'patient' && (
        <p className="text-center text-sm text-gray-500 mt-6">
          New to MediVault?{' '}
          <Link href="/register" className="text-emerald-600 font-medium hover:underline">
            Create a patient account
          </Link>
        </p>
      )}
      {mode === 'staff' && (
        <p className="text-center text-xs text-gray-500 mt-6">Staff and doctor accounts are created by invitation from your hospital.</p>
      )}
    </AuthShell>
  );
}
