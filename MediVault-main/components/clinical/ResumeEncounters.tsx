import Link from 'next/link';
import { useApiQuery } from '../../lib/api/query';
import { formatDateDMY } from '../../utils/helpers';

// "Resume draft" list for the clinician dashboard (brief §7.0.16): my unsigned encounters in
// the active hospital, newest first. Nothing is shown when there are none.
export function ResumeEncounters() {
  const q = useApiQuery('/v1/encounters/mine', { query: { limit: 20 } });
  const open = (q.data?.data ?? []).filter((e) => e.status !== 'SIGNED');
  if (!open.length) return null;
  return (
    <section aria-labelledby="resume-title" className="rounded-2xl border border-gray-200 bg-white p-4">
      <h2 id="resume-title" className="mb-2 text-base font-semibold text-gray-900">
        Encounters to finish
      </h2>
      <ul className="space-y-1 text-sm">
        {open.map((e) => (
          <li key={e.id}>
            <Link
              href={`/doctor/patients/${encodeURIComponent(e.patientId)}/encounters/${encodeURIComponent(e.id)}/`}
              className="text-teal-800 underline"
            >
              {e.patientName}
            </Link>{' '}
            <span className="text-gray-700">
              · {e.status === 'READY_TO_SIGN' ? 'ready to sign' : 'in progress'} · last saved{' '}
              {formatDateDMY(String(e.updatedAt))}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
