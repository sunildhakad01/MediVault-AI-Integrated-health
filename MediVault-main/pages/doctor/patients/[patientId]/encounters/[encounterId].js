import { useRouter } from 'next/router';
import { PatientChartLayout } from '../../../../../components/clinical/PatientBanner';
import { EncounterScreen } from '../../../../../components/clinical/encounter/EncounterScreen';

// An encounter for one patient (brief §7.0.4, §7.0.16), under the identity banner.
export default function DoctorEncounterPage() {
  const router = useRouter();
  const q = router.isReady ? router.query : {};
  const patientId = typeof q.patientId === 'string' ? q.patientId : null;
  const encounterId = typeof q.encounterId === 'string' ? q.encounterId : null;
  return (
    <PatientChartLayout patientId={patientId}>
      <div className="mx-auto max-w-6xl p-4">{patientId && encounterId && <EncounterScreen patientId={patientId} encounterId={encounterId} />}</div>
    </PatientChartLayout>
  );
}
