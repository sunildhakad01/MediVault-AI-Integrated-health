// Content-Security-Policy for the web app (brief §6 Phase 8.12, V12). Scripts run only with
// the per-request nonce ('strict-dynamic' lets those scripts load Next's chunks and the
// payment SDK); no inline handlers, no eval in production, no framing.
//
// Styles: in production a <style> element needs the nonce (Next's own; the toast library's, which
// reads window.__nonce__ — set in lib/csp-nonce; the print windows', which inherit this policy). Only
// style="" attributes (React style props) stay inline-allowed, through style-src-attr. The
// development server injects styles from JS, so development keeps 'unsafe-inline' (with a
// nonce present a browser ignores it).

export interface CspOptions {
  nonce: string;
  dev: boolean;
  /** The page was served over https (directly or behind a TLS proxy). */
  https?: boolean;
  /** Origin of the API when it is not same-origin (the teleconsult socket uses it). */
  apiOrigin?: string | null;
}

const PAYMENTS = 'https://*.razorpay.com';

/** "http://h:3002" → ["http://h:3002", "ws://h:3002"], so the socket upgrade is allowed. */
function withSocket(origin: string): string[] {
  try {
    const u = new URL(origin);
    const ws = `${u.protocol === 'https:' ? 'wss:' : 'ws:'}//${u.host}`;
    return [u.origin, ws];
  } catch {
    return [];
  }
}

export function buildCsp({ nonce, dev, https = false, apiOrigin }: CspOptions): string {
  const connect = ["'self'", PAYMENTS, ...(apiOrigin ? withSocket(apiOrigin) : [])];
  if (dev) connect.push('ws:'); // hot reload
  const directives: Record<string, string[]> = {
    'default-src': ["'self'"],
    'script-src': ["'self'", `'nonce-${nonce}'`, "'strict-dynamic'", ...(dev ? ["'unsafe-eval'"] : [])],
    'script-src-attr': ["'none'"],
    'style-src': dev ? ["'self'", "'unsafe-inline'"] : ["'self'", `'nonce-${nonce}'`],
    'style-src-attr': ["'unsafe-inline'"],
    'img-src': ["'self'", 'data:', 'blob:', PAYMENTS],
    'font-src': ["'self'", 'data:'],
    'connect-src': connect,
    'media-src': ["'self'", 'blob:'],
    'frame-src': [PAYMENTS],
    'worker-src': ["'self'", 'blob:'],
    'manifest-src': ["'self'"],
    'object-src': ["'none'"],
    'base-uri': ["'self'"],
    'form-action': ["'self'"],
    'frame-ancestors': ["'none'"],
  };
  const parts = Object.entries(directives).map(([k, v]) => `${k} ${v.join(' ')}`);
  // Only over https: on a plain-http stack it would rewrite API/socket calls and break them.
  if (https) parts.push('upgrade-insecure-requests');
  return parts.join('; ');
}

/** 128-bit random nonce, base64 (Web Crypto: works in the Edge middleware runtime). */
export function makeNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}
