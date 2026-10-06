import Head from 'next/head';
import { useTranslations } from 'next-intl';
import PatientSkin from '../../components/patient/PatientSkin';

export default function PatientSkinPage() {
  const t = useTranslations('skin');
  return (
    <>
      <Head>
        <title>{`${t('title')} – MediVault`}</title>
      </Head>
      <PatientSkin />
    </>
  );
}
