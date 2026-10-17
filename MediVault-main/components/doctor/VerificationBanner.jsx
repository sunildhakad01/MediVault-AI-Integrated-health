import Link from 'next/link';
import { useRouter } from 'next/router';

// Shown on doctor screens until the clinician's credentials are verified (§7.0.1): clinical work
// is refused by the API until then, so the next step is always the onboarding wizard.
export default function VerificationBanner() {
  const router = useRouter();
  if (router.pathname === '/doctor/onboarding') return null;
  return (
    <div role="status" className="mb-4 rounded-xl border-2 border-amber-600 bg-amber-50 p-3 text-sm text-amber-900">
      <p className="font-medium">
        Your credentials are awaiting verification — clinical work opens once they are verified.
      </p>
      <Link href="/doctor/onboarding" className="font-semibold underline">
        Complete or review your onboarding
      </Link>
    </div>
  );
}
