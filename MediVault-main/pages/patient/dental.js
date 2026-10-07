import Head from 'next/head';
import { useTranslations } from 'next-intl';
import PatientDental from '../../components/patient/PatientDental';

export default function PatientDentalPage() {
  const t = useTranslations('dental');
  return (
    <>
      <Head>
        <title>{`${t('title')} – MediVault`}</title>
      </Head>
      <PatientDental />
    </>
  );
}
