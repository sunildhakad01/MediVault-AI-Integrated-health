import * as React from 'react';
import { QueryClient, useQuery, type UseQueryOptions } from '@tanstack/react-query';
import { apiGet, type Input, type Output, type PathFor } from './typed';

interface HttpishError {
  response?: { status?: number; headers?: Record<string, string> };
  code?: string;
}

/** Only idempotent reads are retried, and only for failures a retry can fix. */
export function isRetryable(error: unknown): boolean {
  const e = error as HttpishError;
  if (e?.code === 'ERR_CANCELED') return false;
  const status = e?.response?.status;
  if (status === undefined) return true; // network error or timeout
  return status === 429 || status >= 500;
}

/** The server's request id of a failed call, for error reports and the error UI. */
export function requestIdOf(error: unknown): string | null {
  const h = (error as HttpishError)?.response?.headers;
  return h?.['x-request-id'] ?? null;
}

export function makeQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: (failures, error) => failures < 3 && isRetryable(error),
        retryDelay: (attempt) => Math.min(1000 * 2 ** attempt, 8000),
        staleTime: 30_000,
        refetchOnWindowFocus: false,
      },
      // Writes are never retried automatically: a retry is a new user decision with the
      // same Idempotency-Key, made by the caller.
      mutations: { retry: false },
    },
  });
}

type QueryOpts<P extends PathFor<'get'>> = Omit<
  UseQueryOptions<Output<P, 'get'>, unknown, Output<P, 'get'>, readonly unknown[]>,
  'queryKey' | 'queryFn'
>;

/** A typed GET. The request is aborted when the component unmounts or the key changes. */
export function useApiQuery<P extends PathFor<'get'>>(path: P, input?: Input<P, 'get'>, options?: QueryOpts<P>) {
  return useQuery({
    queryKey: ['api', path, input ?? null] as const,
    queryFn: ({ signal }) => apiGet(path, input, { signal }),
    ...options,
  });
}

/**
 * A typed GET about one patient. The patient id is the first part of the key, so a late
 * response for patient A is stored under A and can never render in patient B's view
 * (F-FE-7); switching patient aborts A's request. Disabled until a patient is known.
 */
export function usePatientQuery<P extends PathFor<'get'>>(
  patientId: string | null | undefined,
  path: P,
  input?: Input<P, 'get'>,
  options?: QueryOpts<P>,
) {
  return useQuery({
    queryKey: ['patient', patientId ?? null, path, input ?? null] as const,
    queryFn: ({ signal }) => apiGet(path, input, { signal }),
    ...options,
    enabled: Boolean(patientId) && (options?.enabled ?? true),
  });
}

/** `value`, updated only after it has stopped changing for `ms` (search inputs). */
export function useDebouncedValue<T>(value: T, ms = 300): T {
  const [v, setV] = React.useState(value);
  React.useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}
