import { NextResponse, type NextRequest } from 'next/server';
import { buildCsp, makeNonce } from './lib/csp';
import { API_ORIGIN } from './lib/apiOrigin';

// Per-request CSP nonce. The nonce reaches _document through the x-nonce request header
// and is put on every script Next renders. Static assets and the API proxy are skipped.
export function middleware(req: NextRequest) {
  const nonce = makeNonce();
  const csp = buildCsp({
    nonce,
    dev: process.env.NODE_ENV !== 'production',
    https: req.nextUrl.protocol === 'https:' || req.headers.get('x-forwarded-proto') === 'https',
    apiOrigin: API_ORIGIN,
  });
  const headers = new Headers(req.headers);
  headers.set('x-nonce', nonce);
  const res = NextResponse.next({ request: { headers } });
  res.headers.set('Content-Security-Policy', csp);
  return res;
}

export const config = {
  matcher: [
    {
      source: '/((?!api/|_next/static|_next/image|favicon.ico|.*\\.(?:png|jpg|jpeg|svg|webp|ico|txt|xml)$).*)',
      missing: [{ type: 'header', key: 'next-router-prefetch' }],
    },
  ],
};
