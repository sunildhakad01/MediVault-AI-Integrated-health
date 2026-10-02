// Small-secret encryption under the key-encryption key (KEK, brief §3.6).
// AES-256-GCM; output = version(1) | iv(12) | tag(16) | ciphertext, stored with
// the KEK id so `npm run keys:rotate` (Phase 6) can re-wrap. Large files use
// per-file data keys (platform/files, Phase 6).
import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto';

const VERSION = 1;

function kek(): Buffer {
  const raw = process.env.MV_KEK;
  if (!raw) throw new Error('MV_KEK is not configured');
  const key = Buffer.from(raw, 'base64');
  if (key.length !== 32) throw new Error('MV_KEK must be 32 bytes');
  return key;
}

export const currentKekId = (): string => process.env.MV_KEK_ID || 'kek-1';

/** Encrypts a small secret. `context` is bound as additional authenticated data. */
export function seal(plaintext: string | Buffer, context: string): { ciphertext: Buffer; keyId: string } {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', kek(), iv);
  cipher.setAAD(Buffer.from(context));
  const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return { ciphertext: Buffer.concat([Buffer.from([VERSION]), iv, cipher.getAuthTag(), body]), keyId: currentKekId() };
}

export function open(ciphertext: Uint8Array, context: string): Buffer {
  const buf = Buffer.from(ciphertext);
  if (buf[0] !== VERSION) throw new Error('unknown secretbox version');
  const decipher = createDecipheriv('aes-256-gcm', kek(), buf.subarray(1, 13));
  decipher.setAAD(Buffer.from(context));
  decipher.setAuthTag(buf.subarray(13, 29));
  return Buffer.concat([decipher.update(buf.subarray(29)), decipher.final()]);
}

/** Purpose-bound key derived from the KEK (e.g. for OTP HMACs); never stored. */
export function derivedKey(purpose: string): Buffer {
  return Buffer.from(hkdfSync('sha256', kek(), Buffer.alloc(0), `medivault:${purpose}`, 32));
}

/** HMAC-SHA256 hex under a derived key. */
export function keyedHash(purpose: string, value: string): string {
  return createHmac('sha256', derivedKey(purpose)).update(value).digest('hex');
}
