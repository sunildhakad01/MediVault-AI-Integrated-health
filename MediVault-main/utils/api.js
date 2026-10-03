import axios from 'axios';
import { authEvents } from './authEvents';

// Same-origin: Next.js rewrites /api/* to the Express API, so the browser only
// ever talks to its own origin and the session cookie (__Host-mv_sid, HttpOnly)
// is sent automatically. Nothing auth-related is ever kept in web storage.
const apiClient = axios.create({
  baseURL: '/api',
  headers: { 'Content-Type': 'application/json' },
  withCredentials: true,
  timeout: 30000,
});

const UNSAFE = new Set(['post', 'put', 'patch', 'delete']);

/** The CSRF token is the readable half of the double-submit pair. */
export function csrfToken() {
  if (typeof document === 'undefined') return null;
  const m = document.cookie.match(/(?:^|;\s*)__Host-mv_csrf=([^;]+)/);
  return m ? decodeURIComponent(m[1]) : null;
}

apiClient.interceptors.request.use((config) => {
  // next.config has trailingSlash: true — add it here so requests are rewritten
  // straight to the API instead of taking a 308 detour first.
  if (config.url && !/\/(\?|$)/.test(config.url)) config.url = config.url.replace(/(\?|$)/, '/$1');
  if (UNSAFE.has(String(config.method).toLowerCase())) {
    const token = csrfToken();
    if (token) config.headers['X-CSRF-Token'] = token;
  }
  return config;
});

// Requests that must not trigger the re-auth / lock / step-up UI themselves.
const AUTH_FLOW = /^\/?v1\/(auth\/(login|logout|me|unlock|step-up|register|pin-reset|password-reset|mfa\/totp)|invites\/(lookup|accept))/;

apiClient.interceptors.response.use(
  (res) => res,
  async (error) => {
    const original = error.config || {};
    const status = error.response?.status;
    const code = error.response?.data?.error?.code;
    if (original._retried || AUTH_FLOW.test(original.url || '')) return Promise.reject(error);

    // Single-flight: concurrent failures wait on one modal, then retry once.
    let resolved = false;
    if (status === 401) resolved = await authEvents.request('reauth', code);
    else if (status === 423) resolved = await authEvents.request('unlock');
    else if (status === 403 && code === 'STEP_UP_REQUIRED') resolved = await authEvents.request('step-up');
    else return Promise.reject(error);

    if (!resolved) return Promise.reject(error);
    original._retried = true;
    return apiClient(original);
  },
);

/**
 * The human-readable message of a failed request (API envelope
 * `{ error: { code, message } }`, or an older `{ error: "text" }`), or undefined
 * so callers can supply their own fallback: `errorMessage(err) || "Failed to save"`.
 */
export function errorMessage(err) {
  const data = err?.response?.data;
  if (!data) return undefined;
  if (typeof data.error === 'string') return data.error;
  return data.error?.message || (typeof data.message === 'string' ? data.message : undefined);
}

/** The stable machine code of a failed request (e.g. SLOT_TAKEN), or undefined. */
export function errorCode(err) {
  return err?.response?.data?.error?.code || err?.response?.data?.code;
}

/** A fresh Idempotency-Key for one user action (reuse it when retrying that action). */
export function idempotencyKey() {
  return typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/**
 * Every item of a cursor-paginated v1 list (`{ data, meta: { nextCursor } }`),
 * fetched 100 at a time, up to `max` items.
 */
export async function fetchAllPages(path, params = {}, max = 2000) {
  const items = [];
  let cursor;
  do {
    const { data } = await apiClient.get(path, { params: { ...params, limit: 100, ...(cursor && { cursor }) } });
    items.push(...data.data);
    cursor = data.meta?.nextCursor;
  } while (cursor && items.length < max);
  return items;
}

export default apiClient;
