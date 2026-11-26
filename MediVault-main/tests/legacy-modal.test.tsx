import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Modal } from '../components/common/Modal';
import { Dialog } from '../components/ui/overlay';

// The shared legacy Modal (billing, lab, appointments) on Radix: named by its title, focus moves
// in and comes back to the opener, Escape and a click outside close it.

function Harness({ onClose }: { onClose: () => void }) {
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open invoice
      </button>
      <Modal
        isOpen={open}
        onClose={() => {
          onClose();
          setOpen(false);
        }}
        title="Invoice INV-1"
      >
        <label htmlFor="amount">Amount</label>
        <input id="amount" />
      </Modal>
    </>
  );
}

describe('legacy Modal', () => {
  it('is a dialog named by its title; focus moves in, Escape closes, focus returns', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);
    const opener = screen.getByRole('button', { name: 'Open invoice' });
    await user.click(opener);
    const dialog = screen.getByRole('dialog', { name: 'Invoice INV-1' });
    expect(dialog.contains(document.activeElement)).toBe(true);
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
    // Radix gives focus back once the panel has unmounted.
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  it('Tab stays inside the dialog', async () => {
    const user = userEvent.setup();
    render(<Harness onClose={() => {}} />);
    await user.click(screen.getByRole('button', { name: 'Open invoice' }));
    const dialog = screen.getByRole('dialog');
    for (let i = 0; i < 3; i += 1) {
      await user.tab();
      expect(dialog.contains(document.activeElement)).toBe(true);
    }
  });

  it('a click outside the panel closes it', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);
    await user.click(screen.getByRole('button', { name: 'Open invoice' }));
    const outside = document.querySelector('[data-state="open"].fixed');
    expect(outside).not.toBeNull();
    await user.pointer({ keys: '[MouseLeft]', target: outside as Element });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('ui/overlay Dialog', () => {
  it('gives focus back to the button that opened it', async () => {
    const user = userEvent.setup();
    function OverlayHarness() {
      const [open, setOpen] = React.useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Edit allergy
          </button>
          <Dialog open={open} onOpenChange={setOpen} title="Edit allergy">
            <input aria-label="Substance" />
          </Dialog>
        </>
      );
    }
    render(<OverlayHarness />);
    const opener = screen.getByRole('button', { name: 'Edit allergy' });
    await user.click(opener);
    expect(screen.getByRole('dialog', { name: 'Edit allergy' }).contains(document.activeElement)).toBe(true);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });
});
