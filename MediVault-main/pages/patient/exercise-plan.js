import Head from 'next/head';
import { useTranslations } from 'next-intl';
import PatientExercisePlan from '../../components/patient/PatientExercisePlan';

export default function PatientExercisePlanPage() {
  const t = useTranslations('exercisePlan');
  return (
    <>
      <Head>
        <title>{`${t('title')} – MediVault`}</title>
      </Head>
      <PatientExercisePlan />
    </>
  );
}
