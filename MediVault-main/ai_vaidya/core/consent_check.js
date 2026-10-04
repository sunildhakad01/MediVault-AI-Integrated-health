// AI-Vaidya — consent_check.js | MediVault Platform
// ===================================================
// Asks the API whether the signed-in clinician holds an active consent for a patient
// (GET /api/v1/consents/check/:patientId, as that user). Not cached: a revocation
// takes effect on the next question. Fails CLOSED — no answer means no consent (N-19).

const { BACKEND_URL, sessionHeaders } = require('../api/backend_auth');

/**
 * @param {string} patientId  the patient the question is about
 * @param {object} cred       the caller's session credential (cookie + CSRF), see backend_auth
 * @returns {Promise<{ allowed: boolean }>}
 */
async function checkConsent(patientId, cred) {
  if (!patientId || !cred) return { allowed: false };
  try {
    const res = await fetch(`${BACKEND_URL}/api/v1/consents/check/${encodeURIComponent(patientId)}`, {
      headers: sessionHeaders(cred),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) {
      console.warn(`[consent_check] consent check answered ${res.status} — denying`);
      return { allowed: false };
    }
    const body = await res.json();
    return { allowed: body?.data?.hasConsent === true };
  } catch (err) {
    console.error('[consent_check] consent check failed, denying access:', err.name);
    return { allowed: false };
  }
}

module.exports = { checkConsent };
