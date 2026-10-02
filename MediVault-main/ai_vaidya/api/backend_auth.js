// AI-Vaidya — backend_auth.js | MediVault Platform
// ==================================================
// Resolves a bearer token to a user by asking the Express API (the single auth
// system). Fails closed: any error, timeout or non-200 answer means "no user".

const BACKEND_URL = process.env.BACKEND_URL || 'http://localhost:3002';

async function verifyWithBackend(token) {
  if (!token) return null;
  try {
    const res = await fetch(`${BACKEND_URL}/api/auth/verify`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return null;
    const data = await res.json();
    return data?.valid && data?.user ? data.user : null;
  } catch (err) {
    console.error(`[AI-Vaidya] auth backend unreachable: ${err.name}`);
    return null;
  }
}

module.exports = { verifyWithBackend };
