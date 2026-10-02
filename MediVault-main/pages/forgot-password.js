import AuthShell from '../components/auth/AuthShell';
import ResetFlow from '../components/auth/ResetFlow';

// Also the first-password path for staff accounts created before passwords existed.
export default function ForgotPasswordPage() {
  return (
    <AuthShell title="Reset Password" heading="Set or reset your password" subtitle="Doctors, hospital staff and administrators">
      <ResetFlow kind="password" />
    </AuthShell>
  );
}
