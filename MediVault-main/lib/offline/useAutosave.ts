import * as React from 'react';
import type { WriteRequest } from './queue';

// IndexedDB (Dexie) is loaded on first use, not with the page (Phase 8.10 budget).
const drafts = () => import('./drafts');
const queue = () => import('./queue');

// Autosave for encounter forms (brief §6 Phase 8.6, F-FE-5, B-43):
// - every change → encrypted device copy after 1 s;
// - every change → server draft after 10 s (idempotent PUT with the record's version),
//   queued if offline and replayed later;
// - on mount, an unsaved device copy is offered back ("Restored unsaved draft from 10:42");
// - "Saved 12 s ago" reflects the SERVER, never the device copy.

export type ServerState = 'idle' | 'saving' | 'saved' | 'queued' | 'conflict' | 'error';

export interface AutosaveOptions<T> {
  /** Stable per record, e.g. "consultation:<appointmentId>". Never contains patient names. */
  formKey: string;
  value: T;
  /** False until the form has loaded its server state (nothing is saved before that). */
  ready: boolean;
  /** Builds the server draft write for a value; omit for device-only autosave. */
  serverWrite?: (value: T) => WriteRequest;
  /** The server accepted a draft (directly or on replay); e.g. remember the new version. */
  onServerSaved?: (response: unknown) => void;
  localDelayMs?: number;
  serverDelayMs?: number;
}

export function useAutosave<T>({
  formKey,
  value,
  ready,
  serverWrite,
  onServerSaved,
  localDelayMs = 1_000,
  serverDelayMs = 10_000,
}: AutosaveOptions<T>) {
  const serialized = JSON.stringify(value);
  // The server's copy as last loaded or saved; "dirty" is any difference from it.
  const [baseline, setBaseline] = React.useState<string | null>(null);
  if (ready && baseline === null) setBaseline(serialized);
  const dirty = ready && baseline !== null && serialized !== baseline;

  const [restored, setRestored] = React.useState<{ value: T; savedAt: number } | null>(null);
  const [serverState, setServerState] = React.useState<ServerState>('idle');
  const [serverSavedAt, setServerSavedAt] = React.useState<number | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  // Latest inputs for timers and replay callbacks (written after render, read in callbacks).
  const latest = React.useRef({ value, serialized, serverWrite, onServerSaved });
  React.useLayoutEffect(() => {
    latest.current = { value, serialized, serverWrite, onServerSaved };
  });

  // Offer back a device copy that differs from what the server holds.
  const loaded = baseline !== null;
  React.useEffect(() => {
    if (!loaded) return;
    let cancelled = false;
    drafts()
      .then((m) => m.loadLocalDraft<T>(formKey))
      .then((d) => {
        if (!cancelled && d && JSON.stringify(d.value) !== latest.current.serialized) setRestored(d);
      })
      .catch((err: unknown) => setError(`The device copy could not be read: ${(err as Error).message}`));
    return () => {
      cancelled = true;
    };
  }, [loaded, formKey]);

  // Device copy, 1 s after the last change.
  React.useEffect(() => {
    if (!dirty) return;
    const t = setTimeout(() => {
      drafts()
        .then((m) => m.saveLocalDraft(formKey, latest.current.value))
        .catch((err: unknown) => setError(`Could not keep a copy on this device: ${(err as Error).message}`));
    }, localDelayMs);
    return () => clearTimeout(t);
  }, [dirty, serialized, formKey, localDelayMs]);

  const saveToServer = React.useCallback(async (): Promise<ServerState> => {
    const { value: snapshot, serialized: snap, serverWrite: build } = latest.current;
    if (!build) return 'idle';
    setServerState('saving');
    setError(null);
    try {
      const r = await (await queue()).sendOrQueue(build(snapshot));
      if (r.status === 'queued') {
        setServerState('queued');
        return 'queued';
      }
      latest.current.onServerSaved?.(r.data);
      setBaseline(snap);
      setServerSavedAt(Date.now());
      setServerState('saved');
      // The device copy is only dropped if nothing was typed while the save was in flight.
      if (latest.current.serialized === snap) await (await drafts()).clearLocalDraft(formKey);
      return 'saved';
    } catch (err) {
      const e = err as { response?: { status?: number; data?: { error?: { message?: string } } } };
      const failed = e.response?.status === 409 ? 'conflict' : 'error';
      setServerState(failed);
      setError(e.response?.data?.error?.message ?? 'The draft was not saved to the server.');
      return failed;
    }
  }, [formKey]);

  // Server draft, 10 s after the last change.
  const hasServer = Boolean(serverWrite);
  React.useEffect(() => {
    if (!dirty || !hasServer) return;
    const t = setTimeout(() => void saveToServer(), serverDelayMs);
    return () => clearTimeout(t);
  }, [dirty, hasServer, serialized, serverDelayMs, saveToServer]);

  // Queued drafts accepted on replay count as server saves; conflicts surface here.
  React.useEffect(() => {
    let off: Array<() => void> = [];
    let cancelled = false;
    queue()
      .then((q) => {
        if (cancelled) return;
        off = [
          q.onReplayed(({ coalesceKey, data }) => {
            if (coalesceKey !== formKey) return;
            latest.current.onServerSaved?.(data);
            setServerSavedAt(Date.now());
            setServerState('saved');
          }),
          q.subscribeQueue((s) => {
            if (s.conflicts.some((c) => c.coalesceKey === formKey)) setServerState('conflict');
          }),
        ];
      })
      .catch((err: unknown) => setError(`Offline sync unavailable: ${(err as Error).message}`));
    return () => {
      cancelled = true;
      for (const f of off) f();
    };
  }, [formKey]);

  /** After the user resolves a conflict, keeps a restored draft, or the record is finalised. */
  const markSaved = React.useCallback(
    async (savedValue: T) => {
      setBaseline(JSON.stringify(savedValue));
      setServerSavedAt(Date.now());
      setServerState('saved');
      await (await drafts()).clearLocalDraft(formKey);
    },
    [formKey],
  );

  return {
    restored,
    dismissRestored: () => setRestored(null),
    discardRestored: async () => {
      setRestored(null);
      await (await drafts()).clearLocalDraft(formKey);
    },
    dirty,
    serverState,
    serverSavedAt,
    error,
    saveNow: saveToServer,
    markSaved,
  };
}
