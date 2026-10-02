// AI-Vaidya — backend_auth.js | MediVault Platform
// ==================================================
// The API is the single auth system (brief §3.3). AI-Vaidya routes are served
// same-origin, so the browser sends its session cookies here; we forward them
// to the API, which decides who the user is. Fails closed: any error, timeout,
// unfinished sign-in or locked session means "no user".

const BACKEND_URL = process.env.BACKEND_URL || 'http://localhost:3002';
const CSRF_COOKIE = '__Host-mv_csrf';

function readCookie(header, name) {
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

/** The caller's session credential (their cookies), or null. */
function sessionCredential(req) {
  const cookie = req.headers.cookie || '';
  if (!cookie.includes('__Host-mv_sid=')) return null;
  return { cookie, csrf: readCookie(cookie, CSRF_COOKIE) };
}

/** Headers that let a server-side call act as the signed-in user. */
function sessionHeaders(cred) {
  if (!cred) return {};
  return { cookie: cred.cookie, ...(cred.csrf ? { 'x-csrf-token': cred.csrf } : {}) };
}

/** Double-submit CSRF check for unsafe AI-Vaidya requests. */
function csrfOk(req) {
  const header = req.headers['x-csrf-token'];
  const cookie = readCookie(req.headers.cookie, CSRF_COOKIE);
  return typeof header === 'string' && !!cookie && header === cookie;
}

async function verifyWithBackend(cred) {
  if (!cred) return null;
  try {
    const res = await fetch(`${BACKEND_URL}/api/v1/auth/me`, {
      headers: sessionHeaders(cred),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return null;
    const data = (await res.json())?.data;
    if (!data?.user || data.session?.stage !== 'ACTIVE' || data.session?.locked) return null;
    return { ...data.user, activeHospitalId: data.session.activeHospitalId };
  } catch (err) {
    console.error(`[AI-Vaidya] auth backend unreachable: ${err.name}`);
    return null;
  }
}

module.exports = { verifyWithBackend, sessionCredential, sessionHeaders, csrfOk, BACKEND_URL };
