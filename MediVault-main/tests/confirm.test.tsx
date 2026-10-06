import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useConfirmAction } from '../components/ui';

function Harness({ action }: { action: () => Promise<void> }) {
  const [ask, dialog] = useConfirmAction();
  return (
    <>
      <button
        type="button"
        onClick={() =>
          ask({
            title: 'Revoke access to your records?',
            description: 'Dr. Rao will no longer be able to open your records.',
            confirmLabel: "Revoke Dr. Rao's access",
            action,
          })
        }
      >
        Revoke
      </button>
      {dialog}
    </>
  );
}

describe('useConfirmAction (8.9)', () => {
  it('does nothing until the named action is confirmed', async () => {
    const action = vi.fn().mockResolvedValue(undefined);
    render(<Harness action={action} />);
    await userEvent.click(screen.getByRole('button', { name: 'Revoke' }));
    expect(await screen.findByRole('alertdialog', { name: 'Revoke access to your records?' })).toBeTruthy();
    expect(action).not.toHaveBeenCalled();
    await userEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(action).not.toHaveBeenCalled();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('runs the action on confirm and closes only after it succeeds', async () => {
    const action = vi.fn().mockResolvedValue(undefined);
    render(<Harness action={action} />);
    await userEvent.click(screen.getByRole('button', { name: 'Revoke' }));
    await userEvent.click(await screen.findByRole('button', { name: "Revoke Dr. Rao's access" }));
    expect(action).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  });

  it("keeps the dialog open and shows the server's message when the action fails", async () => {
    const action = vi.fn().mockRejectedValue(new Error('This consent was already revoked'));
    render(<Harness action={action} />);
    await userEvent.click(screen.getByRole('button', { name: 'Revoke' }));
    await userEvent.click(await screen.findByRole('button', { name: "Revoke Dr. Rao's access" }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('already revoked'));
    expect(screen.getByRole('alertdialog')).toBeTruthy();
  });
});
