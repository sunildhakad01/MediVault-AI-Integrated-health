import Head from "next/head";
import { useTranslations } from "next-intl";
import PatientDietPlan from "../../components/patient/PatientDietPlan";

export default function PatientDietPlanPage() {
  const t = useTranslations("dietPlan");
  return (
    <>
      <Head>
        <title>{`${t("title")} – MediVault`}</title>
      </Head>
      <PatientDietPlan />
    </>
  );
}
