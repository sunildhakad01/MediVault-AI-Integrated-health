import * as React from 'react';
import Link from 'next/link';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Button } from '../ui/button';
import { EmptyState, ErrorState, Skeleton } from '../ui/states';
import { apiGet } from '../../lib/api/typed';
import { requestIdOf } from '../../lib/api/query';
import { formatDateDMY } from '../../utils/helpers';

// The unified patient timeline (brief §7.0.10), newest first. Categories the patient's
// consent does not cover for this clinician are named, not silently missing.

const ICON: Record<string, string> = {
  appointment: 'Appointment',
  encounter: 'Encounter',
  diagnosis: 'Diagnosis',
  prescription: 'Prescription',
  investigation: 'Investigation',
  clinical_image: 'Photograph',
  follow_up: 'Follow-up',
  document: 'Document',
};
const CATEGORY: Record<string, string> = {
  DIAGNOSES: 'diagnoses',
  PRESCRIPTIONS: 'prescriptions',
  LAB: 'investigations',
  CLINICAL_PHOTOS: 'clinical photographs',
  DOCUMENTS: 'documents',
  ENCOUNTERS: 'encounters',
};

export function PatientTimeline({
  patientId,
  encounterHref,
}: {
  patientId: string;
  encounterHref?: (id: string) => string;
}) {
  const q = useInfiniteQuery({
    queryKey: ['patient', patientId, 'timeline'],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) =>
      apiGet(
        '/v1/patients/{patientId}/timeline',
        { path: { patientId }, query: { limit: 20, ...(pageParam && { cursor: pageParam }) } },
        { signal },
      ),
    getNextPageParam: (last) => last.data.nextCursor,
  });
  if (q.isPending) return <Skeleton lines={5} />;
  if (q.isError)
    return (
      <ErrorState
        message="The timeline could not be loaded."
        requestId={requestIdOf(q.error)}
        onRetry={() => q.refetch()}
      />
    );
  const events = q.data.pages.flatMap((p) => p.data.events);
  const hidden = q.data.pages[0]?.data.hiddenCategories ?? [];
  return (
    <section aria-labelledby="timeline-title" className="space-y-3 rounded-2xl border border-gray-200 bg-white p-4">
      <h3 id="timeline-title" className="text-base font-semibold text-gray-900">
        Timeline
      </h3>
      {hidden.length > 0 && (
        <p className="text-sm text-gray-700">
          Not shown — not covered by this patient&apos;s consent to you:{' '}
          {hidden.map((h) => CATEGORY[h] ?? h).join(', ')}.
        </p>
      )}
      {events.length === 0 ? (
        <EmptyState title="Nothing recorded yet" />
      ) : (
        <ol className="space-y-2">
          {events.map((e) => (
            <li key={e.key} className="flex gap-3 border-l-2 border-teal-700 pl-3">
              <div>
                <p className="text-xs text-gray-600">
                  {formatDateDMY(String(e.at))} · {ICON[e.type] ?? e.type}
                  {e.workspace && e.workspace !== 'GENERAL' ? ` · ${e.workspace.toLowerCase()}` : ''}
                </p>
                <p className="text-sm font-medium text-gray-900">
                  {encounterHref && e.type === 'encounter' ? (
                    <Link href={encounterHref(e.ref.id)} className="text-teal-800 underline">
                      {e.title}
                    </Link>
                  ) : (
                    e.title
                  )}
                </p>
                {e.detail && <p className="text-sm text-gray-800">{e.detail}</p>}
              </div>
            </li>
          ))}
        </ol>
      )}
      {q.hasNextPage && (
        <Button variant="secondary" onClick={() => q.fetchNextPage()} loading={q.isFetchingNextPage}>
          Show older
        </Button>
      )}
    </section>
  );
}
