import * as React from 'react';
import { useOnline } from '../../lib/offline/connectivity';
import type { QueueState } from '../../lib/offline/queue';
import { useAuth } from '../../context/AuthContext';
import { ConfirmDialog } from '../ui';

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * App-wide connection and sync state (brief §6 Phase 8.7, B-49). Never claims success:
 * queued writes are "pending sync" until the server has accepted them.
 */
export function OnlineBanner() {
  const online = useOnline();
  const { logout } = useAuth() as unknown as { logout: (o?: { force?: boolean }) => Promise<unknown> };
  const [q, setQ] = React.useState<QueueState>({ pending: 0, conflicts: [], failed: [], replaying: false });
  const [blockedLogout, setBlockedLogout] = React.useState<number | null>(null);
  React.useEffect(() => {
    // Loaded after first paint: IndexedDB code stays out of the shared bundle.
    let off: (() => void) | null = null;
    let cancelled = false;
    void import('../../lib/offline/queue')
      .then(async (m) => {
        if (cancelled) return;
        off = m.subscribeQueue(setQ);
        // Writes left queued by an earlier page load (e.g. the tab was closed while offline).
        if (navigator.onLine && (await m.pendingCount()) > 0) await m.replayQueue();
      })
      .catch((err: unknown) => console.warn('Offline queue unavailable:', (err as Error).message));
    return () => {
      cancelled = true;
      off?.();
    };
  }, []);
  React.useEffect(() => {
    const onBlocked = (e: Event) => setBlockedLogout((e as CustomEvent<{ pending: number }>).detail.pending);
    window.addEventListener('mv:logout-blocked', onBlocked);
    return () => window.removeEventListener('mv:logout-blocked', onBlocked);
  }, []);

  const dialog = (
    <ConfirmDialog
      open={blockedLogout !== null}
      onOpenChange={(o) => !o && setBlockedLogout(null)}
      title="Sign out with unsynced changes?"
      description={`${plural(blockedLogout ?? 0, 'change has', 'changes have')} not reached the server yet. Signing out removes ${
        blockedLogout === 1 ? 'it' : 'them'
      } from this device for good. Reconnect and wait for "synced" to keep ${blockedLogout === 1 ? 'it' : 'them'}.`}
      confirmLabel={`Sign out and discard ${plural(blockedLogout ?? 0, 'change', 'changes')}`}
      cancelLabel="Stay signed in"
      onConfirm={async () => {
        await logout({ force: true });
      }}
    />
  );

  const problems = q.conflicts.length + q.failed.length;
  if (online && q.pending === 0 && problems === 0) return dialog;

  let text: string;
  let tone: string;
  if (!online) {
    text = `You are offline. ${
      q.pending
        ? `${plural(q.pending, 'change is', 'changes are')} kept on this device and will be sent when you reconnect.`
        : 'New changes will be kept on this device until you reconnect.'
    }`;
    tone = 'bg-amber-100 text-amber-950 border-amber-300';
  } else if (q.pending) {
    text = `${q.replaying ? 'Syncing' : 'Waiting to sync'} ${plural(q.pending, 'change', 'changes')}…`;
    tone = 'bg-sky-100 text-sky-950 border-sky-300';
  } else {
    text = `${plural(problems, 'change', 'changes')} could not be saved and ${problems === 1 ? 'needs' : 'need'} your review on the screen where ${problems === 1 ? 'it was' : 'they were'} made.`;
    tone = 'bg-red-100 text-red-950 border-red-300';
  }
  return (
    <>
      <div
        role="status"
        aria-live="polite"
        data-testid="online-banner"
        className={`sticky top-0 z-50 border-b px-4 py-2 text-center text-sm font-medium ${tone}`}
      >
        {text}
      </div>
      {dialog}
    </>
  );
}
