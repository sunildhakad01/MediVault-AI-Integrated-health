import Head from "next/head";
import HospitalErasureReview from "../../components/hospital/HospitalErasureReview";

export default function HospitalErasurePage() {
  return (
    <>
      <Head>
        <title>Erasure requests – MediVault</title>
      </Head>
      <HospitalErasureReview />
    </>
  );
}
