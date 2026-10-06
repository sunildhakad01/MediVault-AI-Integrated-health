import * as React from 'react';
import { ConfirmDialog } from '../ui/overlay';

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Sign-out with unsynced writes: asks before discarding them (loaded only when needed). */
export default function LogoutBlockedDialog({
  pending,
  onCancel,
  onConfirm,
}: {
  pending: number;
  onCancel: () => void;
  onConfirm: () => Promise<void>;
}) {
  return (
    <ConfirmDialog
      open
      onOpenChange={(o) => !o && onCancel()}
      title="Sign out with unsynced changes?"
      description={`${plural(pending, 'change has', 'changes have')} not reached the server yet. Signing out removes ${
        pending === 1 ? 'it' : 'them'
      } from this device for good. Reconnect and wait for "synced" to keep ${pending === 1 ? 'it' : 'them'}.`}
      confirmLabel={`Sign out and discard ${plural(pending, 'change', 'changes')}`}
      cancelLabel="Stay signed in"
      onConfirm={onConfirm}
    />
  );
}
