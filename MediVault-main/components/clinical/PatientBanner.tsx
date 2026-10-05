import * as React from 'react';
import { usePatientQuery } from '../../lib/api/query';
import type { Output } from '../../lib/api/typed';
import { cn } from '../../lib/cn';

export type BannerPatient = Output<'/v1/patients/{patientId}/banner', 'get'>['data'];

/** Stable hue per patient: two patients open one after another never share a colour by accident. */
export function stripeColour(patientId: string): string {
  let h = 0;
  for (let i = 0; i < patientId.length; i++) h = (h * 31 + patientId.charCodeAt(i)) >>> 0;
  return `hsl(${h % 360} 70% 38%)`;
}

const SEX: Record<string, string> = { Male: 'M', Female: 'F', Other: 'Other' };

function AllergyChip({ p }: { p: BannerPatient }) {
  if (p.allergyStatus === 'NO_KNOWN_ALLERGIES') {
    return (
      <span className="rounded-full bg-green-100 px-3 py-1 text-sm font-semibold text-green-900">
        NKA — no known allergies
      </span>
    );
  }
  if (p.allergyStatus === 'KNOWN_ALLERGIES') {
    return (
      <span className="rounded-full bg-red-100 px-3 py-1 text-sm font-semibold text-red-900">
        Allergies recorded — review before prescribing
      </span>
    );
  }
  return (
    <span className="rounded-full bg-amber-100 px-3 py-1 text-sm font-semibold text-amber-900">
      Allergies not yet assessed
      {p.patientReportedAllergies.length > 0 && (
        <span className="font-normal"> · patient-reported (unverified): {p.patientReportedAllergies.join(', ')}</span>
      )}
    </span>
  );
}

/** The identity strip itself (data already loaded). Also rendered inside the Rx/plan drawer. */
export function PatientBannerView({ patient, className }: { patient: BannerPatient; className?: string }) {
  const sex = patient.gender ? (SEX[patient.gender] ?? patient.gender) : null;
  return (
    <section
      aria-label={`Patient: ${patient.fullName}`}
      data-testid="patient-banner"
      className={cn(
        'flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-gray-200 bg-white py-2 pl-4 pr-4',
        className,
      )}
      style={{ borderLeft: `8px solid ${stripeColour(patient.id)}` }}
    >
      <h2 className="text-lg font-bold text-gray-900">{patient.fullName}</h2>
      <span className="text-sm text-gray-800">
        {patient.age !== null ? `${patient.age} y` : 'Age unknown'}
        {sex ? ` · ${sex}` : ''}
      </span>
      <span className="text-sm text-gray-800">
        MRN <span className="font-mono font-semibold">{patient.uniquePatientId}</span>
      </span>
      <AllergyChip p={patient} />
      {patient.hospital && <span className="ml-auto text-sm text-gray-700">{patient.hospital.name}</span>}
    </section>
  );
}

const PinnedPatient = React.createContext<BannerPatient | null>(null);

/** The patient whose chart is open. Clinical widgets read the patient from here, never from props or URLs they parse themselves. */
export function usePinnedPatient(): BannerPatient | null {
  return React.useContext(PinnedPatient);
}

/**
 * Mandatory layout for every clinical route about one patient (B-42): a non-scrolling
 * identity banner, and the pinned patient for everything inside. Nothing renders until the
 * banner has loaded, so no clinical content can appear without the patient identified.
 */
export function usePatientBanner(patientId: string | null) {
  return usePatientQuery(patientId, '/v1/patients/{patientId}/banner', { path: { patientId: patientId ?? '' } });
}

export function PatientChartLayout({ patientId, children }: { patientId: string | null; children: React.ReactNode }) {
  const q = usePatientBanner(patientId);
  const status = (q.error as { response?: { status?: number } } | null)?.response?.status;

  if (!patientId || q.isPending) {
    return (
      <div role="status" className="border-b border-gray-200 bg-white p-4 text-sm text-gray-700">
        Loading patient…
      </div>
    );
  }
  if (q.isError || !q.data) {
    return (
      <div role="alert" className="m-4 rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-900">
        {status === 403 || status === 404
          ? 'You do not have access to this patient. Their consent may not cover you, or it was revoked.'
          : 'Could not load this patient. Check your connection and try again.'}
      </div>
    );
  }
  return (
    <PinnedPatient.Provider value={q.data.data}>
      <div className="sticky top-0 z-20 shadow-sm">
        <PatientBannerView patient={q.data.data} />
      </div>
      {children}
    </PinnedPatient.Provider>
  );
}
