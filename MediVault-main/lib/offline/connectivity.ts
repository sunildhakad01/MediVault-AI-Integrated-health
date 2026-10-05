import * as React from 'react';

// Online/offline as the app experiences it (brief §6 Phase 8.7): the browser's own signal,
// confirmed by a liveness ping to the API (a laptop on Wi-Fi with no route to the server is
// offline for our purposes). When the API comes back, queued writes are replayed in order.

const PING_URL = '/health/live/';
const PING_EVERY_MS = { online: 30_000, offline: 5_000 };
const PING_TIMEOUT_MS = 4_000;

async function ping(): Promise<boolean> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), PING_TIMEOUT_MS);
  try {
    const res = await fetch(PING_URL, { cache: 'no-store', signal: ctrl.signal });
    return res.ok;
  } catch {
    // An unreachable API is the answer being measured, not an error to report.
    return false;
  } finally {
    clearTimeout(t);
  }
}

type Listener = (online: boolean) => void;
const listeners = new Set<Listener>();
let online = typeof navigator === 'undefined' ? true : navigator.onLine;
let timer: ReturnType<typeof setTimeout> | null = null;

function set(next: boolean) {
  const cameBack = next && !online;
  online = next;
  for (const l of listeners) l(online);
  // The queue (IndexedDB) is loaded only when there may be something to replay.
  if (cameBack) void import('./queue').then((q) => q.replayQueue());
}

async function check() {
  const ok = typeof navigator !== 'undefined' && navigator.onLine ? await ping() : false;
  set(ok);
  schedule();
}

function schedule() {
  if (timer) clearTimeout(timer);
  if (listeners.size) timer = setTimeout(check, online ? PING_EVERY_MS.online : PING_EVERY_MS.offline);
}

function start() {
  window.addEventListener('online', () => void check());
  window.addEventListener('offline', () => {
    set(false);
    schedule();
  });
  void check();
}
let started = false;

function subscribe(onChange: () => void): () => void {
  if (!started) {
    started = true;
    start();
  }
  const l: Listener = () => onChange();
  listeners.add(l);
  schedule();
  return () => {
    listeners.delete(l);
  };
}

/** Current connectivity, re-rendering on change (server render: assume online). */
export function useOnline(): boolean {
  return React.useSyncExternalStore(
    subscribe,
    () => online,
    () => true,
  );
}
