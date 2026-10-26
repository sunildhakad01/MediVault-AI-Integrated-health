import Head from 'next/head';
import dynamic from 'next/dynamic';
import { useAuth } from '../../context/AuthContext';
import { Skeleton } from '../../components/ui/states';

// Vitals outside an encounter (brief §8.1 "Vitals entry"): nurses and doctors.
const NurseVitals = dynamic(() => import('../../components/hospital/NurseVitals'), {
  loading: () => <Skeleton lines={4} />,
});

export default function VitalsPage() {
  const { user } = useAuth();
  const role = user?.role;
  return (
    <>
      <Head>
        <title>Record vitals – MediVault</title>
      </Head>
      <div className="max-w-4xl mx-auto px-4 py-8 space-y-6">
        <h1 className="text-2xl font-bold text-gray-900">Record vitals</h1>
        {(role === 'nurse' || role === 'doctor') && <NurseVitals />}
        {role && !['nurse', 'doctor'].includes(role) && (
          <p className="text-sm text-gray-700">Vitals are recorded by nurses and doctors.</p>
        )}
      </div>
    </>
  );
}
