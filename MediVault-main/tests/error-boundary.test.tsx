import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ErrorBoundary } from '../components/ErrorBoundary';

function Boom({ fail }: { fail: boolean }) {
  if (fail) {
    const err = Object.assign(new Error('render failed'), {
      response: { status: 500, headers: { 'x-request-id': 'req-xyz' } },
    });
    throw err;
  }
  return <p>chart ok</p>;
}

describe('ErrorBoundary (FE-P2)', () => {
  it('contains a render crash, shows the request id, and recovers on retry', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined); // React logs caught errors
    let fail = true;
    function Harness() {
      return <Boom fail={fail} />;
    }
    render(
      <ErrorBoundary boundary="route" route="/doctor/patients/[patientId]">
        <Harness />
      </ErrorBoundary>,
    );
    expect(screen.getByRole('alert').textContent).toContain('req-xyz');
    fail = false;
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(screen.getByText('chart ok')).toBeTruthy();
  });

  it('resets when the route changes', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const view = render(
      <ErrorBoundary boundary="route" route="/a">
        <Boom fail />
      </ErrorBoundary>,
    );
    expect(screen.getByRole('alert')).toBeTruthy();
    view.rerender(
      <ErrorBoundary boundary="route" route="/b">
        <Boom fail={false} />
      </ErrorBoundary>,
    );
    expect(screen.getByText('chart ok')).toBeTruthy();
  });
});
