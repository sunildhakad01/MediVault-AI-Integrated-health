import * as React from 'react';
import { cn } from '../../lib/cn';
import { EmptyState, ErrorState, Skeleton } from './states';

export interface Column<T> {
  key: string;
  header: string;
  cell: (row: T) => React.ReactNode;
  /** Hidden from the stacked (mobile) card when it duplicates the card title. */
  hideOnCard?: boolean;
  className?: string;
}

/**
 * Responsive table: a real <table> with a caption from `md` up, and a stacked card list
 * (each value labelled with its column header) on small screens. Loading, empty and error
 * states are built in so pages cannot forget them.
 */
export function DataTable<T>({
  caption,
  columns,
  rows,
  rowKey,
  loading,
  error,
  onRetry,
  empty,
  cardTitle,
}: {
  caption: string;
  columns: readonly Column<T>[];
  rows: readonly T[] | undefined;
  rowKey: (row: T) => string;
  loading?: boolean;
  error?: { message?: string; requestId?: string | null } | null;
  onRetry?: () => void;
  empty?: { title: string; description?: React.ReactNode; action?: React.ReactNode };
  cardTitle?: (row: T) => React.ReactNode;
}) {
  if (loading) return <Skeleton lines={4} />;
  if (error) return <ErrorState message={error.message} requestId={error.requestId} onRetry={onRetry} />;
  if (!rows || rows.length === 0) return <EmptyState title={empty?.title ?? 'Nothing here yet'} {...empty} />;

  return (
    <>
      <div className="hidden overflow-x-auto md:block">
        <table className="w-full text-left text-sm">
          <caption className="sr-only">{caption}</caption>
          <thead className="border-b border-gray-200 text-xs uppercase tracking-wide text-gray-700">
            <tr>
              {columns.map((c) => (
                <th key={c.key} scope="col" className={cn('px-3 py-2 font-semibold', c.className)}>
                  {c.header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {rows.map((r) => (
              <tr key={rowKey(r)}>
                {columns.map((c) => (
                  <td key={c.key} className={cn('px-3 py-3 text-gray-900', c.className)}>
                    {c.cell(r)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="space-y-3 md:hidden" aria-label={caption}>
        {rows.map((r) => (
          <li key={rowKey(r)} className="rounded-2xl border border-gray-200 bg-white p-4">
            {cardTitle && <div className="mb-2 font-medium text-gray-900">{cardTitle(r)}</div>}
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
              {columns
                .filter((c) => !c.hideOnCard)
                .map((c) => (
                  <React.Fragment key={c.key}>
                    <dt className="text-gray-700">{c.header}</dt>
                    <dd className="min-w-0 text-gray-900">{c.cell(r)}</dd>
                  </React.Fragment>
                ))}
            </dl>
          </li>
        ))}
      </ul>
    </>
  );
}
