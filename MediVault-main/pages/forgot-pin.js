import AuthShell from '../components/auth/AuthShell';
import ResetFlow from '../components/auth/ResetFlow';

export default function ForgotPinPage() {
  return (
    <AuthShell title="Reset PIN" heading="Reset your PIN" subtitle="Patients">
      <ResetFlow kind="pin" />
    </AuthShell>
  );
}
