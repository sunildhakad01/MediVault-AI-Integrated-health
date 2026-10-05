import { useRouter } from 'next/router';
import DoctorConsultation from '../../components/doctor/DoctorConsultation';

// The app shell (_app.js) already provides the Layout.
export default function DoctorConsultationPage() {
  const router = useRouter();
  const { appointmentId } = router.query;
  return <DoctorConsultation appointmentId={appointmentId} />;
}
