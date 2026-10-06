import { useState } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/router';

// The Rx drawer (Radix) loads when first opened (Phase 8.10).
const Drawer = dynamic(() => import('../../../components/ui/overlay').then((m) => m.Drawer), { ssr: false });
import { PatientBannerView, PatientChartLayout, usePinnedPatient } from '../../../components/clinical/PatientBanner';
import { Button } from '../../../components/ui/button';
import { EmptyState, ErrorState, Skeleton } from '../../../components/ui/states';
import { requestIdOf, usePatientQuery } from '../../../lib/api/query';
import { apiSend } from '../../../lib/api/typed';
import { errorMessage } from '../../../utils/api';
import { PatientTimeline } from '../../../components/clinical/PatientTimeline';
import { formatDateDMY } from '../../../utils/helpers';

// The prescriber is heavy and only needed when the drawer opens.
const DoctorPrescribeMedicine = dynamic(() => import('../../../components/doctor/DoctorPrescribeMedicine'), {
  ssr: false,
  loading: () => <Skeleton lines={6} />,
});

function Section({ title, shown, children }) {
  return (
    <section className="rounded-2xl border border-gray-200 bg-white p-4">
      <h3 className="mb-2 text-base font-semibold text-gray-900">{title}</h3>
      {shown ? children : <p className="text-sm text-gray-700">Not covered by this patient&apos;s consent to you.</p>}
    </section>
  );
}

function Chart() {
  const patient = usePinnedPatient();
  const router = useRouter();
  const [rxOpen, setRxOpen] = useState(false);
  const summary = usePatientQuery(patient.id, '/v1/consents/summary/{patientId}', { path: { patientId: patient.id } });
  const appointmentId = typeof router.query.appointmentId === 'string' ? router.query.appointmentId : null;
  const [opening, setOpening] = useState(false);
  const [openError, setOpenError] = useState(null);
  const encounterHref = (id) => `/doctor/patients/${encodeURIComponent(patient.id)}/encounters/${encodeURIComponent(id)}/`;

  // Opens (or resumes) the encounter for this appointment.
  async function startEncounter() {
    setOpening(true);
    setOpenError(null);
    try {
      const res = await apiSend('post', '/v1/encounters', { body: { appointmentId } });
      await router.push(encounterHref(res.data.id));
    } catch (err) {
      setOpenError(errorMessage(err) || 'The encounter could not be opened');
      setOpening(false);
    }
  }

  return (
    <div className="mx-auto max-w-5xl space-y-4 p-4">
      <div className="flex flex-wrap gap-2">
        {appointmentId && (
          <Button onClick={startEncounter} loading={opening}>
            Start encounter for <strong className="ml-1">{patient.fullName}</strong>
          </Button>
        )}
        <Button variant={appointmentId ? 'secondary' : 'primary'} onClick={() => setRxOpen(true)}>
          Prescribe for <strong className="ml-1">{patient.fullName}</strong>
        </Button>
      </div>

      {openError && (
        <p role="alert" className="text-sm text-red-700">
          {openError}
        </p>
      )}
      <PatientTimeline patientId={patient.id} encounterHref={encounterHref} />

      {summary.isPending && <Skeleton lines={6} />}
      {summary.isError && (
        <ErrorState message="The clinical summary could not be loaded." requestId={requestIdOf(summary.error)} onRetry={() => summary.refetch()} />
      )}
      {summary.data && (() => {
        const s = summary.data.data;
        return (
          <div className="grid gap-4 md:grid-cols-2">
            <Section title="Recent appointments" shown={s.recentAppointments.shown}>
              {s.recentAppointments.items.length === 0 ? (
                <EmptyState title="No appointments yet" />
              ) : (
                <ul className="space-y-1 text-sm text-gray-900">
                  {s.recentAppointments.items.map((a) => (
                    <li key={a.id}>
                      {formatDateDMY(a.startsAt)} · {a.status}
                      {a.reason ? ` · ${a.reason}` : ''}
                    </li>
                  ))}
                </ul>
              )}
            </Section>
            <Section title="Recent prescriptions" shown={s.recentPrescriptions.shown}>
              {s.recentPrescriptions.items.length === 0 ? (
                <EmptyState title="No prescriptions yet" />
              ) : (
                <ul className="space-y-1 text-sm text-gray-900">
                  {s.recentPrescriptions.items.map((p) => (
                    <li key={p.id}>{formatDateDMY(p.createdAt)}</li>
                  ))}
                </ul>
              )}
            </Section>
            <Section title="Lab reports" shown={s.recentLabReports.shown}>
              {s.recentLabReports.items.length === 0 ? (
                <EmptyState title="No lab reports yet" />
              ) : (
                <ul className="space-y-1 text-sm text-gray-900">
                  {s.recentLabReports.items.map((r) => (
                    <li key={r.id}>
                      {formatDateDMY(r.createdAt)} · {r.testName ?? 'Report'}
                    </li>
                  ))}
                </ul>
              )}
            </Section>
            <Section title="Documents" shown={s.vaultRecords.shown}>
              {s.vaultRecords.items.length === 0 ? (
                <EmptyState title="No documents yet" />
              ) : (
                <ul className="space-y-1 text-sm text-gray-900">
                  {s.vaultRecords.items.map((r) => (
                    <li key={r.id}>
                      {formatDateDMY(r.createdAt)} · {r.title}
                    </li>
                  ))}
                </ul>
              )}
            </Section>
          </div>
        );
      })()}

      {rxOpen && (
      <Drawer
        open={rxOpen}
        onOpenChange={setRxOpen}
        title={`Prescription for ${patient.fullName}`}
        header={<PatientBannerView patient={patient} />}
      >
        <DoctorPrescribeMedicine pinnedPatient={patient} appointmentId={appointmentId} />
      </Drawer>
      )}
    </div>
  );
}

export default function DoctorPatientChart() {
  const router = useRouter();
  const patientId = router.isReady && typeof router.query.patientId === 'string' ? router.query.patientId : null;
  return (
    <PatientChartLayout patientId={patientId}>
      <Chart />
    </PatientChartLayout>
  );
}
