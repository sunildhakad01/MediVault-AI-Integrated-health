import * as React from 'react';
import { Button } from '../ui/button';
import dynamic from 'next/dynamic';

const ConfirmDialog = dynamic(() => import('../ui/overlay').then((m) => m.ConfirmDialog), { ssr: false });
import type { ServerState } from '../../lib/offline/useAutosave';

const clock = (ms: number) => new Date(ms).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });

function ago(ms: number, now: number): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return `${s} s ago`;
  const m = Math.round(s / 60);
  return m < 60 ? `${m} min ago` : `at ${clock(ms)}`;
}

/** "Saved 12 s ago" — the server's state of this record, never the device copy. */
export function SaveIndicator({
  state,
  savedAt,
  error,
  dirty,
}: {
  state: ServerState;
  savedAt: number | null;
  error: string | null;
  dirty: boolean;
}) {
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 5_000);
    return () => clearInterval(t);
  }, []);
  let text: string;
  let tone = 'text-gray-700';
  if (state === 'saving') text = 'Saving…';
  else if (state === 'queued') {
    text = 'Offline — kept on this device, will be sent when you reconnect';
    tone = 'text-amber-800';
  } else if (state === 'conflict') {
    text = 'Not saved — someone else changed this record';
    tone = 'text-red-800';
  } else if (state === 'error') {
    text = `Not saved — ${error ?? 'try again'}`;
    tone = 'text-red-800';
  } else if (savedAt) text = dirty ? `Unsaved changes · last saved ${ago(savedAt, now)}` : `Saved ${ago(savedAt, now)}`;
  else text = dirty ? 'Unsaved changes' : 'No changes yet';
  return (
    <p role="status" aria-live="polite" data-testid="save-status" className={`text-sm ${tone}`}>
      {text}
    </p>
  );
}

/** Offer back an unsaved device copy found on load. */
export function RestoredDraftNotice({
  savedAt,
  onKeep,
  onDiscard,
}: {
  savedAt: number;
  onKeep: () => void;
  onDiscard: () => void;
}) {
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-3 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900"
    >
      <span className="flex-1">
        Restored unsaved draft from {clock(savedAt)} — it has not been saved to the server yet.
      </span>
      <Button size="sm" onClick={onKeep}>
        Keep restored draft
      </Button>
      <Button size="sm" variant="secondary" onClick={onDiscard}>
        Discard it
      </Button>
    </div>
  );
}

/** In-app confirmation before leaving a form with unsaved changes. */
export function LeaveUnsavedDialog({
  open,
  onStay,
  onLeave,
}: {
  open: boolean;
  onStay: () => void;
  onLeave: () => void;
}) {
  if (!open) return null;
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(o) => !o && onStay()}
      title="Leave without saving?"
      description="Your latest changes have not reached the server. A copy is kept on this device for this session, but other devices will not see it."
      confirmLabel="Leave this page"
      cancelLabel="Stay and keep editing"
      onConfirm={onLeave}
    />
  );
}
