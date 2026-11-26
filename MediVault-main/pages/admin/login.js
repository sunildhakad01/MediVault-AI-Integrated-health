import { useRouter } from 'next/router';
import AuthShell from '../../components/auth/AuthShell';
import SignInFlow from '../../components/auth/SignInFlow';
import { homeFor, useAuth } from '../../context/AuthContext';

// Platform administrators: email + password (+ an e-mailed code on a new device).
// Anyone else who signs in here lands in their own portal; admin pages
// themselves are protected by the API, not by this page.
export default function AdminLoginPage() {
  const router = useRouter();
  const { refresh } = useAuth();

  const done = async () => {
    const me = await refresh();
    if (me?.user) router.push(homeFor(me.user.role));
  };

  return (
    <AuthShell title="Admin Sign In" heading="MediVault Administration" subtitle="Platform administrators only">
      <SignInFlow mode="staff" onDone={done} />
      <p className="text-center text-xs text-gray-500 mt-6">
        Administrator accounts are invited by a super admin. The first one is created on the server with{' '}
        <code>npm run admin:bootstrap</code>.
      </p>
    </AuthShell>
  );
}
