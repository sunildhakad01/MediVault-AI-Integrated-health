import Head from 'next/head';
import { useTranslations } from 'next-intl';
import PatientTherapy from '../../components/patient/PatientTherapy';

export default function PatientTherapyPage() {
  const t = useTranslations('therapy');
  return (
    <>
      <Head>
        <title>{`${t('title')} – MediVault`}</title>
      </Head>
      <PatientTherapy />
    </>
  );
}
