import Head from "next/head";
import { useTranslations } from "next-intl";
import PatientErasureRequests from "../../components/patient/PatientErasureRequests";

export default function PatientErasurePage() {
  const t = useTranslations("erasure");
  return (
    <>
      <Head>
        <title>{`${t("title")} – MediVault`}</title>
      </Head>
      <PatientErasureRequests />
    </>
  );
}
