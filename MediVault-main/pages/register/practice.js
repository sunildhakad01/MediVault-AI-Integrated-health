import dynamic from 'next/dynamic';
import AuthShell from '../../components/auth/AuthShell';
import { Skeleton } from '../../components/ui/states';

const PracticeApplicationForm = dynamic(() => import('../../components/register/PracticeApplicationForm'), {
  loading: () => <Skeleton lines={8} />,
});

// Independent (solo) practice registration (decision 2026-10-06): verified by a MediVault
// platform administrator before anything is active.
export default function PracticeRegisterPage() {
  return (
    <AuthShell
      wide
      title="Register your practice"
      heading="Register your independent practice"
      subtitle="For doctors who practise on their own. MediVault verifies your registration before your practice goes live."
    >
      <PracticeApplicationForm />
    </AuthShell>
  );
}
