import Dexie, { type EntityTable } from 'dexie';
import apiClient from '../../utils/api';

// Device-side storage for drafts and queued writes (brief §6 Phase 8.6/8.7). Everything is
// encrypted with AES-GCM under this session's draft key, which the API keeps sealed in the
// session row and hands only to this session (GET /auth/draft-key, no-store). The key is
// held in memory only: a reload of the same session fetches it again; after logout the
// server no longer has it, so ciphertext left on a shared device cannot be read. Nothing
// here is ever stored in plaintext, and no record of another session is ever decrypted.

export interface Sealed {
  iv: Uint8Array<ArrayBuffer>;
  data: ArrayBuffer;
}

export interface DraftRow {
  /** `${sessionId}:${formKey}` */
  id: string;
  sessionId: string;
  formKey: string;
  savedAt: number;
  sealed: Sealed;
}

export interface QueueRow {
  seq?: number;
  sessionId: string;
  /** Writes with the same key replace each other (a newer full draft supersedes an older one). */
  coalesceKey: string | null;
  label: string;
  createdAt: number;
  status: 'pending' | 'conflict' | 'failed';
  error: string | null;
  sealed: Sealed;
}

class OfflineDb extends Dexie {
  drafts!: EntityTable<DraftRow, 'id'>;
  queue!: EntityTable<QueueRow, 'seq'>;
  constructor() {
    super('medivault-offline');
    this.version(1).stores({ drafts: '&id, sessionId', queue: '++seq, sessionId, coalesceKey, status' });
  }
}

export const offlineDb = new OfflineDb();

let keyPromise: Promise<{ key: CryptoKey; sessionId: string }> | null = null;

/** This session's key (fetched once, kept in memory, non-extractable). */
export function sessionKey(): Promise<{ key: CryptoKey; sessionId: string }> {
  keyPromise ??= (async () => {
    const { data } = await apiClient.get('/v1/auth/draft-key');
    const raw = Uint8Array.from(atob(data.data.key as string), (c) => c.charCodeAt(0));
    const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
    raw.fill(0);
    const sessionId = String(data.data.sessionId);
    // Records of earlier sessions can never be decrypted again: drop them.
    await Promise.all([
      offlineDb.drafts.where('sessionId').notEqual(sessionId).delete(),
      offlineDb.queue.where('sessionId').notEqual(sessionId).delete(),
    ]);
    return { key, sessionId };
  })().catch((err: unknown) => {
    keyPromise = null; // retry on the next call (e.g. after the unlock prompt)
    throw err;
  });
  return keyPromise;
}

async function sealWith(key: CryptoKey, sessionId: string, value: unknown): Promise<Sealed> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(sessionId) },
    key,
    new TextEncoder().encode(JSON.stringify(value)),
  );
  return { iv, data };
}

async function unsealWith<T>(key: CryptoKey, sessionId: string, sealed: Sealed): Promise<T> {
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: sealed.iv, additionalData: new TextEncoder().encode(sessionId) },
    key,
    sealed.data,
  );
  return JSON.parse(new TextDecoder().decode(plain)) as T;
}

export async function seal(value: unknown): Promise<{ sealed: Sealed; sessionId: string }> {
  const { key, sessionId } = await sessionKey();
  return { sealed: await sealWith(key, sessionId, value), sessionId };
}

export async function unseal<T>(sealed: Sealed): Promise<T> {
  const { key, sessionId } = await sessionKey();
  return unsealWith<T>(key, sessionId, sealed);
}

/** Forget the in-memory key (the next use fetches the current session's key). */
export function forgetSessionKey(): void {
  keyPromise = null;
}

/**
 * The same person signed in again after their session expired (in-place re-auth): carry this
 * device's drafts and queued writes over to the new session's key, so nothing typed or queued
 * while the session lapsed is lost. Must run while the old key is still in memory.
 */
export async function rekeyForNewSession(): Promise<void> {
  const previous = keyPromise
    ? await keyPromise.catch((err: unknown) => {
        console.warn('No previous draft key to carry over:', (err as Error).message);
        return null;
      })
    : null;
  keyPromise = null;
  if (!previous) return;
  const open = <T>(x: Sealed) => unsealWith<T>(previous.key, previous.sessionId, x);
  const drafts = await offlineDb.drafts.where('sessionId').equals(previous.sessionId).toArray();
  const queued = await offlineDb.queue.where('sessionId').equals(previous.sessionId).sortBy('seq');
  const plainDrafts = await Promise.all(drafts.map(async (d) => ({ d, v: await open(d.sealed) })));
  const plainQueue = await Promise.all(queued.map(async (q) => ({ q, v: await open(q.sealed) })));
  const next = await sessionKey(); // removes the old session's rows
  // Seal before the transaction: IndexedDB transactions close while awaiting WebCrypto.
  const newDrafts: DraftRow[] = await Promise.all(
    plainDrafts.map(async ({ d, v }) => ({
      ...d,
      id: `${next.sessionId}:${d.formKey}`,
      sessionId: next.sessionId,
      sealed: await sealWith(next.key, next.sessionId, v),
    })),
  );
  const newQueue: QueueRow[] = await Promise.all(
    plainQueue.map(async ({ q, v }) => {
      const row: QueueRow = { ...q, sessionId: next.sessionId, sealed: await sealWith(next.key, next.sessionId, v) };
      delete row.seq; // re-added in order with new sequence numbers
      return row;
    }),
  );
  await offlineDb.transaction('rw', offlineDb.drafts, offlineDb.queue, async () => {
    await offlineDb.drafts.bulkPut(newDrafts);
    await offlineDb.queue.bulkAdd(newQueue); // added in the original order
  });
}

/** Sign-out: forget the key and remove every draft and queued write from this device. */
export async function wipeOfflineData(): Promise<void> {
  keyPromise = null;
  await Promise.all([offlineDb.drafts.clear(), offlineDb.queue.clear()]);
}
