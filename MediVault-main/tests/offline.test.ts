import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { QueueState } from '../lib/offline/queue';

// Brief §6 Phase 8.6/8.7: drafts and queued writes are encrypted at rest under the session's
// draft key, replayed in order, never reported as saved before the server accepts them, and
// a 409 becomes a conflict for the user — never a silent overwrite.

const KEY = Buffer.alloc(32, 7).toString('base64');
let sessionId = 'session-A';
const get = vi.fn();
const request = vi.fn();
vi.mock('../utils/api', () => ({
  default: { get: (...a: unknown[]) => get(...a), request: (...a: unknown[]) => request(...a) },
}));

const { offlineDb, wipeOfflineData, forgetSessionKey, rekeyForNewSession } = await import('../lib/offline/vault');
const { saveLocalDraft, loadLocalDraft } = await import('../lib/offline/drafts');
const queue = await import('../lib/offline/queue');

const networkDown = () => Object.assign(new Error('Network Error'), { code: 'ERR_NETWORK' });
const http = (status: number, message = 'x') =>
  Object.assign(new Error(`HTTP ${status}`), { response: { status, data: { error: { message } } } });

beforeEach(async () => {
  sessionId = 'session-A';
  get.mockReset().mockImplementation(async (url: string) => {
    if (url === '/v1/auth/draft-key') return { data: { data: { key: KEY, sessionId } } };
    throw new Error(`unexpected GET ${url}`);
  });
  request.mockReset();
  await wipeOfflineData();
  Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
});

describe('device drafts', () => {
  it('round-trips a draft and never stores it in plaintext', async () => {
    const value = { chiefComplaint: 'Fever for three days, Asha Verma' };
    await saveLocalDraft('consultation:a1', value);
    const rows = await offlineDb.drafts.toArray();
    expect(rows).toHaveLength(1);
    const stored = Buffer.from(rows[0]?.sealed.data ?? new ArrayBuffer(0)).toString('latin1');
    expect(stored).not.toContain('Asha');
    expect(stored).not.toContain('Fever');
    expect((await loadLocalDraft('consultation:a1'))?.value).toEqual(value);
  });

  it("a new session never reads (and removes) an earlier session's drafts", async () => {
    await saveLocalDraft('consultation:a1', { x: 1 });
    expect(await offlineDb.drafts.count()).toBe(1);
    forgetSessionKey();
    sessionId = 'session-B';
    expect(await loadLocalDraft('consultation:a1')).toBeNull();
    expect(await offlineDb.drafts.count()).toBe(0);
  });

  it('re-signing in after expiry carries drafts and queued writes over to the new session key', async () => {
    await saveLocalDraft('consultation:a1', { chiefComplaint: 'typed before expiry' });
    request.mockRejectedValue(networkDown());
    await queue.sendOrQueue({ method: 'POST', url: '/v1/a', body: { n: 1 }, label: 'A' });
    sessionId = 'session-B'; // the re-auth issued a new session
    await rekeyForNewSession();
    expect((await offlineDb.drafts.toArray()).map((d) => d.sessionId)).toEqual(['session-B']);
    expect((await loadLocalDraft('consultation:a1'))?.value).toEqual({ chiefComplaint: 'typed before expiry' });
    expect(await queue.pendingCount()).toBe(1);
    request.mockReset().mockResolvedValue({ data: {} });
    await queue.replayQueue();
    expect((request.mock.calls[0]?.[0] as { data: unknown }).data).toEqual({ n: 1 });
  });

  it('sign-out wipes every draft and queued write from the device', async () => {
    await saveLocalDraft('consultation:a1', { x: 1 });
    request.mockRejectedValue(networkDown());
    await queue.sendOrQueue({ method: 'POST', url: '/v1/a', body: {}, label: 'A' });
    await wipeOfflineData();
    expect(await offlineDb.drafts.count()).toBe(0);
    expect(await offlineDb.queue.count()).toBe(0);
  });
});

describe('write queue', () => {
  const draft = (text: string) =>
    ({
      method: 'PUT',
      url: '/v1/consultations/a1',
      body: { chiefComplaint: text, version: 3 },
      coalesceKey: 'consultation:a1',
      label: 'Consultation note draft',
    }) as const;

  it('a network failure queues the write (never "sent"), encrypted, and newer drafts replace older ones', async () => {
    request.mockRejectedValue(networkDown());
    expect(await queue.sendOrQueue(draft('one'))).toEqual({ status: 'queued' });
    expect(await queue.sendOrQueue(draft('two'))).toEqual({ status: 'queued' });
    expect(await queue.pendingCount()).toBe(1);
    const raw = Buffer.from((await offlineDb.queue.toArray())[0]?.sealed.data ?? new ArrayBuffer(0)).toString('latin1');
    expect(raw).not.toContain('two');
  });

  it('replays in order when the connection returns and reports each accepted write', async () => {
    request.mockRejectedValue(networkDown());
    await queue.sendOrQueue(draft('final text'));
    await queue.sendOrQueue({
      method: 'POST',
      url: '/v1/consultations/a1/quick-note',
      body: { note: 'n' },
      label: 'Note',
    });
    const replayed: unknown[] = [];
    const off = queue.onReplayed((s) => replayed.push(s.coalesceKey));
    request.mockReset().mockResolvedValue({ data: { success: true, data: { version: 4 } } });
    await queue.replayQueue();
    off();
    expect(request.mock.calls.map((c) => (c[0] as { url: string }).url)).toEqual([
      '/v1/consultations/a1',
      '/v1/consultations/a1/quick-note',
    ]);
    expect((request.mock.calls[0]?.[0] as { data: { chiefComplaint: string } }).data.chiefComplaint).toBe('final text');
    expect(replayed).toEqual(['consultation:a1', null]);
    expect(await queue.pendingCount()).toBe(0);
  });

  it('while anything is queued, new writes queue behind it (order is kept)', async () => {
    request.mockRejectedValueOnce(networkDown());
    await queue.sendOrQueue({ method: 'POST', url: '/v1/a', body: {}, label: 'A' });
    request.mockRejectedValue(networkDown()); // still down for the replay that follows
    expect(await queue.sendOrQueue({ method: 'POST', url: '/v1/b', body: {}, label: 'B' })).toEqual({
      status: 'queued',
    });
    expect(await queue.pendingCount()).toBe(2);
  });

  it('a 409 on replay becomes a conflict for the user; HTTP errors on send are thrown, not queued', async () => {
    request.mockRejectedValue(networkDown());
    await queue.sendOrQueue(draft('mine'));
    request.mockReset().mockRejectedValue(http(409, 'stale version'));
    await queue.replayQueue();
    const seen: { last: QueueState | null } = { last: null };
    const off = queue.subscribeQueue((s) => (seen.last = s));
    await vi.waitFor(() => expect(seen.last?.conflicts).toHaveLength(1));
    off();
    expect(seen.last?.conflicts[0]).toMatchObject({ coalesceKey: 'consultation:a1', error: 'stale version' });
    expect(await queue.pendingCount()).toBe(0);

    await queue.dismissConflicts('consultation:a1');
    expect(await offlineDb.queue.count()).toBe(0);

    request.mockReset().mockRejectedValue(http(422, 'invalid'));
    await expect(queue.sendOrQueue(draft('bad'))).rejects.toThrow('HTTP 422');
    expect(await offlineDb.queue.count()).toBe(0);
  });
});
