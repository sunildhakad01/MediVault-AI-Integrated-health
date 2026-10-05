import apiClient from '../../utils/api';
import { offlineDb, seal, sessionKey, unseal, type QueueRow } from './vault';

// Offline write queue (brief §6 Phase 8.7, B-49). A write that cannot reach the server is
// kept on this device (encrypted) and replayed in order when the connection returns. The
// caller is told "queued", never "saved": success UI only follows a server response.
// A 409 on replay is a conflict the user resolves (merge dialog); it is never overwritten.

export interface WriteRequest {
  method: 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** API path as the client calls it, e.g. "/v1/consultations/abc". */
  url: string;
  body?: unknown;
  headers?: Record<string, string>;
  /** Writes with the same key replace each other while queued (full-state drafts). */
  coalesceKey?: string;
  /** Short human description for the pending-sync list, without patient identifiers. */
  label: string;
}

export type WriteResult<T> = { status: 'sent'; data: T } | { status: 'queued' };

export interface QueueState {
  pending: number;
  conflicts: Array<{ seq: number; coalesceKey: string | null; label: string; error: string | null }>;
  failed: Array<{ seq: number; label: string; error: string | null }>;
  replaying: boolean;
}

type Listener = (s: QueueState) => void;

/** Counting needs the session key; before sign-in (or while locked) there is nothing to count. */
function noSession(err: unknown): void {
  if (process.env.NODE_ENV !== 'production')
    console.debug('offline queue: no session key yet', (err as Error)?.message);
}
const listeners = new Set<Listener>();
let state: QueueState = { pending: 0, conflicts: [], failed: [], replaying: false };

async function refresh(): Promise<void> {
  // Nothing queued: no need for the session key (and no key request from signed-out pages).
  if ((await offlineDb.queue.count()) === 0) {
    state = { ...state, pending: 0, conflicts: [], failed: [] };
    for (const l of listeners) l(state);
    return;
  }
  const { sessionId } = await sessionKey();
  const rows = await offlineDb.queue.where('sessionId').equals(sessionId).sortBy('seq');
  state = {
    ...state,
    pending: rows.filter((r) => r.status === 'pending').length,
    conflicts: rows
      .filter((r) => r.status === 'conflict')
      .map((r) => ({ seq: r.seq as number, coalesceKey: r.coalesceKey, label: r.label, error: r.error })),
    failed: rows
      .filter((r) => r.status === 'failed')
      .map((r) => ({ seq: r.seq as number, label: r.label, error: r.error })),
  };
  for (const l of listeners) l(state);
}

export function subscribeQueue(l: Listener): () => void {
  listeners.add(l);
  l(state);
  void refresh().catch(noSession);
  return () => listeners.delete(l);
}

/** No HTTP response at all: the network (or the API) is unreachable. */
export const isNetworkFailure = (err: unknown): boolean => {
  const e = err as { response?: unknown; code?: string };
  return !e?.response && e?.code !== 'ERR_CANCELED';
};

async function enqueue(req: WriteRequest): Promise<void> {
  const { sealed, sessionId } = await seal({ method: req.method, url: req.url, body: req.body, headers: req.headers });
  await offlineDb.transaction('rw', offlineDb.queue, async () => {
    if (req.coalesceKey) {
      await offlineDb.queue
        .where('coalesceKey')
        .equals(req.coalesceKey)
        .filter((r) => r.sessionId === sessionId && r.status === 'pending')
        .delete();
    }
    const row: QueueRow = {
      sessionId,
      coalesceKey: req.coalesceKey ?? null,
      label: req.label,
      createdAt: Date.now(),
      status: 'pending',
      error: null,
      sealed,
    };
    await offlineDb.queue.add(row);
  });
  await refresh();
}

/**
 * Sends a write now, or — if the server cannot be reached — keeps it for replay. HTTP
 * errors (validation, 403, 409…) are thrown to the caller as usual; only a missing
 * response queues the write. A write is never queued behind a conflict on the same key.
 */
export async function sendOrQueue<T = unknown>(req: WriteRequest): Promise<WriteResult<T>> {
  const blocked = req.coalesceKey && state.conflicts.some((c) => c.coalesceKey === req.coalesceKey);
  const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
  // Writes stay in order: while anything is queued, new writes queue behind it.
  const waiting = state.pending > 0;
  if (!blocked && (offline || waiting)) {
    await enqueue(req);
    if (!offline) void replayQueue();
    return { status: 'queued' };
  }
  try {
    const res = await apiClient.request({ method: req.method, url: req.url, data: req.body, headers: req.headers });
    return { status: 'sent', data: res.data as T };
  } catch (err) {
    if (!isNetworkFailure(err)) throw err;
    await enqueue(req);
    return { status: 'queued' };
  }
}

type Sent = { coalesceKey: string | null; data: unknown };
const sentListeners = new Set<(s: Sent) => void>();
/** Called for every queued write the server accepted on replay (forms update their version). */
export function onReplayed(l: (s: Sent) => void): () => void {
  sentListeners.add(l);
  return () => sentListeners.delete(l);
}

let running: Promise<void> | null = null;

/** Replays pending writes in order; stops at the first network failure. */
export function replayQueue(): Promise<void> {
  running ??= (async () => {
    state = { ...state, replaying: true };
    for (const l of listeners) l(state);
    try {
      const { sessionId } = await sessionKey();
      const rows = (await offlineDb.queue.where('sessionId').equals(sessionId).sortBy('seq')).filter(
        (r) => r.status === 'pending',
      );
      for (const row of rows) {
        const req = await unseal<Pick<WriteRequest, 'method' | 'url' | 'body' | 'headers'>>(row.sealed);
        try {
          const res = await apiClient.request({
            method: req.method,
            url: req.url,
            data: req.body,
            headers: req.headers,
          });
          await offlineDb.queue.delete(row.seq as number);
          for (const l of sentListeners) l({ coalesceKey: row.coalesceKey, data: res.data });
        } catch (err) {
          if (isNetworkFailure(err)) break;
          const e = err as { response?: { status?: number; data?: { error?: { message?: string } } } };
          const status = e.response?.status === 409 ? 'conflict' : 'failed';
          await offlineDb.queue.update(row.seq as number, {
            status,
            error: e.response?.data?.error?.message ?? `HTTP ${e.response?.status ?? '?'}`,
          });
        }
      }
    } finally {
      running = null;
      state = { ...state, replaying: false };
      await refresh().catch(noSession);
    }
  })();
  return running;
}

/** Writes of this session not yet accepted by the server (0 when there is no session key). */
export async function pendingCount(): Promise<number> {
  const rows = await offlineDb.queue.count();
  if (rows === 0) return 0; // nothing queued: no need to fetch the key
  const { sessionId } = await sessionKey();
  return offlineDb.queue
    .where('sessionId')
    .equals(sessionId)
    .filter((r) => r.status === 'pending')
    .count();
}

/** The user resolved a conflict on this record: its conflicted/failed queued writes are superseded. */
export async function dismissConflicts(coalesceKey: string): Promise<void> {
  const { sessionId } = await sessionKey();
  await offlineDb.queue
    .where('coalesceKey')
    .equals(coalesceKey)
    .filter((r) => r.sessionId === sessionId && r.status !== 'pending')
    .delete();
  await refresh();
}

/** Removes a conflicted or failed write once the user has resolved it. */
export async function dismissQueued(seq: number): Promise<void> {
  await offlineDb.queue.delete(seq);
  await refresh();
}
