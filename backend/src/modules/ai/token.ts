// Internal tokens for the AI service (brief §3.3 service-to-service): Ed25519 (EdDSA), 60 s,
// audience-checked, never given to a browser. The API signs with the private key seed; the
// service holds only the public key, so it can check a token but never mint one. The token
// is bound to one request body by its SHA-256, so a captured token cannot carry other input.
import { createHash, createPrivateKey, createPublicKey, randomUUID, sign, type KeyObject } from 'node:crypto';

/** DER prefix of a PKCS#8 Ed25519 private key; the 32-byte seed follows. */
const PKCS8_ED25519 = Buffer.from('302e020100300506032b657004220420', 'hex');
export const TOKEN_TTL_SECONDS = 60;
export const AUDIENCE = 'ai-vaidya';
export const ISSUER = 'medivault-api';

export interface AiClaims {
  actorId: string;
  role: string;
  hospitalId: string | null;
  patientId: string | null;
  purpose: string | null;
  consentGrantId: string | null;
  /** How the patient scope was authorised: SELF, CONSENT, BREAK_GLASS, or NONE (no patient). */
  basis: 'SELF' | 'CONSENT' | 'BREAK_GLASS' | 'NONE';
  requestId: string;
  /** SHA-256 (hex) of the exact request body the token travels with. */
  bodyHash: string;
}

export const bodyHash = (raw: string) => createHash('sha256').update(raw).digest('hex');

export function signingKey(seedBase64: string): KeyObject {
  const seed = Buffer.from(seedBase64, 'base64');
  if (seed.length !== 32) throw new Error('AI_SERVICE_SIGNING_KEY must be 32 bytes, base64');
  return createPrivateKey({ key: Buffer.concat([PKCS8_ED25519, seed]), format: 'der', type: 'pkcs8' });
}

/** The raw 32-byte public key (base64) the AI service is configured with. */
export function publicKeyOf(key: KeyObject): string {
  const spki = createPublicKey(key).export({ format: 'der', type: 'spki' });
  return Buffer.from(spki.subarray(spki.length - 32)).toString('base64');
}

const b64url = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');

export function signInternalToken(claims: AiClaims, key: KeyObject, now = Date.now()): string {
  const iat = Math.floor(now / 1000);
  const head = b64url({ alg: 'EdDSA', typ: 'JWT' });
  const body = b64url({ ...claims, iss: ISSUER, aud: AUDIENCE, iat, exp: iat + TOKEN_TTL_SECONDS, jti: randomUUID() });
  const sig = sign(null, Buffer.from(`${head}.${body}`), key).toString('base64url');
  return `${head}.${body}.${sig}`;
}
