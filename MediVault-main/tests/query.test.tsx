import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';

const get = vi.fn();
vi.mock('../utils/api', () => ({ default: { get: (...a: unknown[]) => get(...a), request: vi.fn() } }));

const { makeQueryClient, usePatientQuery, isRetryable } = await import('../lib/api/query');
const { fillPath, READ_TIMEOUT_MS } = await import('../lib/api/typed');

afterEach(() => get.mockReset());

function Records({ patientId }: { patientId: string }) {
  const q = usePatientQuery(patientId, '/v1/records/patient/{patientId}', { path: { patientId } }, { retry: false });
  if (q.isPending) return <p>loading</p>;
  return <p data-testid="owner">{q.data?.data?.[0]?.id ?? 'none'}</p>;
}

describe('usePatientQuery (F-FE-7)', () => {
  it("never renders a late response for patient A in patient B's view, and aborts A", async () => {
    const pending = new Map<string, { resolve: (v: unknown) => void; signal: AbortSignal }>();
    get.mockImplementation(
      (url: string, cfg: { signal: AbortSignal; timeout: number }) =>
        new Promise((resolve) => {
          expect(cfg.timeout).toBe(READ_TIMEOUT_MS);
          pending.set(url, { resolve, signal: cfg.signal });
        }),
    );
    const client = makeQueryClient();
    const view = render(
      <QueryClientProvider client={client}>
        <Records patientId="patient-A" />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(pending.has('/v1/records/patient/patient-A')).toBe(true));

    view.rerender(
      <QueryClientProvider client={client}>
        <Records patientId="patient-B" />
      </QueryClientProvider>,
    );
    const aPending = pending.get('/v1/records/patient/patient-A');
    expect(aPending?.signal.aborted).toBe(true);

    // B answers first, then A's response arrives late.
    await act(async () => {
      pending.get('/v1/records/patient/patient-B')?.resolve({ data: { success: true, data: [{ id: 'rec-of-B' }] } });
    });
    await waitFor(() => expect(screen.getByTestId('owner').textContent).toBe('rec-of-B'));
    await act(async () => {
      pending.get('/v1/records/patient/patient-A')?.resolve({ data: { success: true, data: [{ id: 'rec-of-A' }] } });
    });
    expect(screen.getByTestId('owner').textContent).toBe('rec-of-B');
  });

  it('does not fetch until a patient is pinned', () => {
    function NoPatient() {
      usePatientQuery(null, '/v1/records/patient/{patientId}', { path: { patientId: '' } });
      return null;
    }
    render(
      <QueryClientProvider client={makeQueryClient()}>
        <NoPatient />
      </QueryClientProvider>,
    );
    expect(get).not.toHaveBeenCalled();
  });
});

describe('retry policy', () => {
  it('retries network errors, 429 and 5xx only', () => {
    expect(isRetryable({})).toBe(true);
    expect(isRetryable({ response: { status: 503 } })).toBe(true);
    expect(isRetryable({ response: { status: 429 } })).toBe(true);
    expect(isRetryable({ response: { status: 403 } })).toBe(false);
    expect(isRetryable({ response: { status: 404 } })).toBe(false);
    expect(isRetryable({ code: 'ERR_CANCELED' })).toBe(false);
  });

  it('never retries writes', () => {
    expect(makeQueryClient().getDefaultOptions().mutations?.retry).toBe(false);
  });
});

describe('fillPath', () => {
  it('encodes values and refuses missing ones', () => {
    expect(fillPath('/v1/records/patient/{patientId}', { patientId: 'a/b?c' })).toBe('/v1/records/patient/a%2Fb%3Fc');
    expect(() => fillPath('/v1/records/patient/{patientId}', {})).toThrow(/patientId/);
  });
});

// Compile-time contract checks (tsc runs over tests/): wrong paths and params do not type-check.
export function typeChecks() {
  function Probe() {
    // @ts-expect-error — not an API path
    usePatientQuery('p', '/v1/no-such-route', {});
    // @ts-expect-error — path parameter name must match the contract
    usePatientQuery('p', '/v1/records/patient/{patientId}', { path: { id: 'p' } });
    return null;
  }
  return Probe;
}
