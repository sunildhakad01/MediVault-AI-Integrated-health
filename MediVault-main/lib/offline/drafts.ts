import { offlineDb, seal, sessionKey, unseal } from './vault';

// Local (device) copy of a form being edited — written within a second of every change so a
// crash, reload or dropped connection never loses typed work (F-FE-5, B-43). The server
// draft remains the record; this is the safety net until the server has confirmed it.

export async function saveLocalDraft(formKey: string, value: unknown): Promise<number> {
  const { sealed, sessionId } = await seal(value);
  const savedAt = Date.now();
  await offlineDb.drafts.put({ id: `${sessionId}:${formKey}`, sessionId, formKey, savedAt, sealed });
  return savedAt;
}

export async function loadLocalDraft<T>(formKey: string): Promise<{ value: T; savedAt: number } | null> {
  const { sessionId } = await sessionKey();
  const row = await offlineDb.drafts.get(`${sessionId}:${formKey}`);
  if (!row) return null;
  return { value: await unseal<T>(row.sealed), savedAt: row.savedAt };
}

export async function clearLocalDraft(formKey: string): Promise<void> {
  const { sessionId } = await sessionKey();
  await offlineDb.drafts.delete(`${sessionId}:${formKey}`);
}
