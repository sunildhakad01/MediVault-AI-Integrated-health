import * as React from 'react';
import { FiAlertTriangle, FiInbox } from 'react-icons/fi';
import { cn } from '../../lib/cn';
import { Button } from './button';

// Every data view has three non-happy states; these keep them consistent and announced.

export function Skeleton({ className, lines = 3 }: { className?: string; lines?: number }) {
  return (
    <div role="status" aria-live="polite" className={cn('space-y-2', className)}>
      <span className="sr-only">Loading…</span>
      {Array.from({ length: lines }, (_, i) => (
        <div
          key={i}
          aria-hidden="true"
          className="h-4 rounded bg-gray-200 motion-safe:animate-pulse"
          style={{ width: `${100 - i * 12}%` }}
        />
      ))}
    </div>
  );
}

export function EmptyState({
  title,
  description,
  action,
  icon,
}: {
  title: string;
  description?: React.ReactNode;
  action?: React.ReactNode;
  icon?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col items-center rounded-2xl border border-dashed border-gray-300 px-6 py-10 text-center">
      <span className="text-3xl text-gray-500" aria-hidden="true">
        {icon ?? <FiInbox />}
      </span>
      <p className="mt-3 text-base font-medium text-gray-900">{title}</p>
      {description && <p className="mt-1 text-sm text-gray-700">{description}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

/**
 * A failed load. Shows the server's request id (when known) so support can trace the
 * failure; never shows stack traces or raw server bodies.
 */
export function ErrorState({
  title = "Couldn't load this",
  message,
  requestId,
  onRetry,
}: {
  title?: string;
  message?: string;
  requestId?: string | null;
  onRetry?: () => void;
}) {
  return (
    <div role="alert" className="rounded-2xl border border-red-200 bg-red-50 px-6 py-6">
      <div className="flex items-start gap-3">
        <FiAlertTriangle className="mt-0.5 shrink-0 text-red-700" aria-hidden="true" />
        <div className="min-w-0">
          <p className="font-medium text-red-900">{title}</p>
          {message && <p className="mt-1 text-sm text-red-800">{message}</p>}
          {requestId && (
            <p className="mt-1 text-xs text-red-800">
              Reference: <code className="break-all">{requestId}</code>
            </p>
          )}
          {onRetry && (
            <Button variant="secondary" size="sm" className="mt-3" onClick={onRetry}>
              Try again
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
