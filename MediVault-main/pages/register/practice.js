import AuthShell from '../../components/auth/AuthShell';
// A static import: the form is this page's whole content, and Next.js already splits code per page.
import PracticeApplicationForm from '../../components/register/PracticeApplicationForm';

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
