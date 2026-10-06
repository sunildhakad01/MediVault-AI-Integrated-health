import Head from 'next/head';
import MyPractice from '../../components/doctor/MyPractice';

export default function DoctorPracticePage() {
  return (
    <>
      <Head>
        <title>My practice – MediVault</title>
      </Head>
      <MyPractice />
    </>
  );
}
