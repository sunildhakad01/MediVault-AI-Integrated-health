import Link from 'next/link';
import { useRouter } from 'next/router';
import AuthShell from '../../components/auth/AuthShell';
import SignInFlow from '../../components/auth/SignInFlow';
import { homeFor, useAuth } from '../../context/AuthContext';

// Hospital administrators and staff: email + password (+ an e-mailed code on a new device).
export default function HospitalLoginPage() {
  const router = useRouter();
  const { refresh } = useAuth();

  const done = async () => {
    const me = await refresh();
    if (me?.user) router.push(homeFor(me.user.role));
  };

  return (
    <AuthShell title="Hospital Sign In" heading="Hospital Portal" subtitle="Administrators, doctors and hospital staff">
      <SignInFlow mode="staff" onDone={done} />
      <p className="text-center text-sm text-gray-500 mt-6">
        Registering a new hospital?{' '}
        <Link href="/hospital/register" className="text-emerald-600 font-medium hover:underline">
          Apply here
        </Link>
      </p>
    </AuthShell>
  );
}
