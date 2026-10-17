import * as React from 'react';
import { Button } from '../ui/button';
import { ErrorState, Skeleton } from '../ui/states';
import { requestIdOf, useApiQuery } from '../../lib/api/query';
import { downloadFile } from '../../utils/files';
import { formatDateDMY } from '../../utils/helpers';

// Documents filed with a hospital or independent-practice application (N-32), for the platform
// administrator deciding it: the establishment's own and, for a practice, the owner's credentials.
// Downloads are audited.
export default function ApplicationDocumentsReview({ hospitalId }: { hospitalId: string }) {
  const q = useApiQuery('/v1/platform/hospitals/{id}/documents', { path: { id: hospitalId } });
  if (q.isPending) return <Skeleton lines={3} />;
  if (q.isError)
    return (
      <ErrorState
        message="The documents could not be loaded."
        requestId={requestIdOf(q.error)}
        onRetry={() => q.refetch()}
      />
    );
  const docs = q.data.data;
  return (
    <section aria-label="Application documents" className="space-y-2 text-sm">
      <h4 className="text-lg font-bold text-gray-900">Documents ({docs.length})</h4>
      {docs.length === 0 ? (
        <p className="text-gray-700">No documents filed yet.</p>
      ) : (
        <ul className="space-y-2">
          {docs.map((d) => (
            <li
              key={d.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-white p-3"
            >
              <span>
                <span className="font-medium text-gray-900">{d.label}</span>
                {d.owner === 'DOCTOR' ? ' (practice owner)' : ''} — {d.filename}, {formatDateDMY(String(d.createdAt))}
              </span>
              <Button
                size="sm"
                variant="ghost"
                onClick={() =>
                  void downloadFile(`/v1/platform/hospitals/${hospitalId}/documents/${d.id}/file`, d.filename)
                }
              >
                Download {d.label.toLowerCase()}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
