// @ts-check
// AI-Vaidya — internal_token.js | MediVault Platform
// ===================================================
// The only credential this service accepts (brief §3.3, Phase 11.1): a 60-second Ed25519
// token signed by the API (backend/src/modules/ai/token.ts), audience "ai-vaidya", bound to
// the SHA-256 of the exact request body, used once. The service holds only the public key,
// so it can check tokens but never mint them. Browsers never see these tokens.

const { createHash, createPublicKey, timingSafeEqual, verify } = require('node:crypto');

/** DER prefix of an SPKI Ed25519 public key; the 32-byte key follows. */
const SPKI_ED25519 = Buffer.from('302a300506032b6570032100', 'hex');
const AUDIENCE = 'ai-vaidya';
const ISSUER = 'medivault-api';
const MAX_TTL_SECONDS = 60;
const SKEW_SECONDS = 5;
const BASES = new Set(['SELF', 'CONSENT', 'BREAK_GLASS', 'NONE']);

/** @typedef {import('./types').Claims} Claims */

class TokenError extends Error {
  /** @param {string} code */
  constructor(code) {
    super(code);
    this.code = code;
  }
}

/**
 * @param {string | undefined} publicKeyBase64
 * @returns {import('node:crypto').KeyObject}
 */
function verifierFrom(publicKeyBase64) {
  const raw = Buffer.from(String(publicKeyBase64 || ''), 'base64');
  if (raw.length !== 32) throw new Error('AI_SERVICE_VERIFY_KEY must be a 32-byte Ed25519 public key, base64');
  return createPublicKey({ key: Buffer.concat([SPKI_ED25519, raw]), format: 'der', type: 'spki' });
}

/** @param {string} part @returns {Record<string, any>} */
const decode = (part) => {
  try {
    return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
  } catch {
    throw new TokenError('MALFORMED');
  }
};

/** Token ids already used, until they expire (a token is good for one request). */
class ReplayGuard {
  constructor() {
    /** @type {Map<string, number>} */
    this.seen = new Map();
  }
  /** @param {string} jti @param {number} exp @param {number} nowSec */
  claim(jti, exp, nowSec) {
    for (const [id, until] of this.seen) if (until < nowSec) this.seen.delete(id);
    if (this.seen.has(jti)) return false;
    this.seen.set(jti, exp);
    return true;
  }
}

/**
 * The verified claims, or throws TokenError. `rawBody` is the request body exactly as received
 * ('' for a GET).
 * @param {string | undefined} token
 * @param {import('node:crypto').KeyObject} key
 * @param {string} rawBody
 * @param {ReplayGuard} [guard]
 * @param {number} [now]
 * @returns {Claims}
 */
function verifyInternalToken(token, key, rawBody, guard, now = Date.now()) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3 || parts.some((p) => !p)) throw new TokenError('MALFORMED');
  const [head, body, sig] = parts;
  const header = decode(head);
  if (header?.alg !== 'EdDSA' || header?.typ !== 'JWT') throw new TokenError('BAD_ALGORITHM');
  let signature;
  try {
    signature = Buffer.from(sig, 'base64url');
  } catch {
    throw new TokenError('MALFORMED');
  }
  if (!verify(null, Buffer.from(`${head}.${body}`), key, signature)) throw new TokenError('BAD_SIGNATURE');
  const c = decode(body);
  const nowSec = Math.floor(now / 1000);
  if (c.iss !== ISSUER || c.aud !== AUDIENCE) throw new TokenError('WRONG_AUDIENCE');
  if (!Number.isInteger(c.iat) || !Number.isInteger(c.exp) || c.exp - c.iat > MAX_TTL_SECONDS)
    throw new TokenError('BAD_LIFETIME');
  if (c.iat > nowSec + SKEW_SECONDS || c.exp < nowSec - SKEW_SECONDS) throw new TokenError('EXPIRED');
  if (typeof c.jti !== 'string' || !c.jti) throw new TokenError('MALFORMED');
  if (typeof c.actorId !== 'string' || typeof c.role !== 'string' || !BASES.has(c.basis))
    throw new TokenError('MALFORMED');
  // A patient in scope must come with how it was authorised; none without one.
  if ((c.patientId === null) !== (c.basis === 'NONE')) throw new TokenError('BAD_SCOPE');
  const hash = createHash('sha256').update(rawBody || '').digest();
  const claimed = Buffer.from(typeof c.bodyHash === 'string' ? c.bodyHash : '', 'hex');
  if (claimed.length !== hash.length || !timingSafeEqual(claimed, hash)) throw new TokenError('BODY_MISMATCH');
  if (guard && !guard.claim(c.jti, c.exp, nowSec)) throw new TokenError('REPLAYED');
  return /** @type {Claims} */ (c);
}

module.exports = { verifyInternalToken, verifierFrom, ReplayGuard, TokenError, AUDIENCE, ISSUER };
