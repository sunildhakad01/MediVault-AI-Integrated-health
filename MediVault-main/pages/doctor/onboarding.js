import Head from 'next/head';
import OnboardingWizard from '../../components/doctor/OnboardingWizard';

export default function DoctorOnboardingPage() {
  return (
    <>
      <Head>
        <title>Your onboarding – MediVault</title>
      </Head>
      <OnboardingWizard />
    </>
  );
}
