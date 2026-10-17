import { useEffect } from 'react';
import { useRouter } from 'next/router';

// First login now goes through the onboarding wizard (§7.0.1); weekly hours are set in
// "Availability" once verified. Old links land on the wizard.
export default function DoctorFirstLogin() {
  const router = useRouter();
  useEffect(() => {
    router.replace('/doctor/onboarding');
  }, [router]);
  return null;
}
