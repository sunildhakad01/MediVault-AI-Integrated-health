// Small-secret encryption under the key-encryption key (KEK, brief §3.6).
// AES-256-GCM; output = version(1) | iv(12) | tag(16) | ciphertext, stored with
// the KEK id so `npm run keys:rotate` can re-wrap. Large files use per-file data
// keys (platform/files).
import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto';

const VERSION = 1;

function decodeKey(name: string, raw: string | undefined): Buffer {
  if (!raw) throw new Error(`${name} is not configured`);
  const key = Buffer.from(raw, 'base64');
  if (key.length !== 32) throw new Error(`${name} must be 32 bytes`);
  return key;
}

const kek = (): Buffer => decodeKey('MV_KEK', process.env.MV_KEK);

export const currentKekId = (): string => process.env.MV_KEK_ID || 'kek-1';

/** The key with this id: the current KEK, or MV_KEK_PREVIOUS while a rotation is in progress. */
function kekById(keyId: string): Buffer {
  if (keyId === currentKekId()) return kek();
  if (process.env.MV_KEK_PREVIOUS_ID && keyId === process.env.MV_KEK_PREVIOUS_ID) {
    return decodeKey('MV_KEK_PREVIOUS', process.env.MV_KEK_PREVIOUS);
  }
  throw new Error(`no key available for key id ${keyId}`);
}

/** Encrypts a small secret. `context` is bound as additional authenticated data. */
export function seal(plaintext: string | Buffer, context: string): { ciphertext: Buffer; keyId: string } {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', kek(), iv);
  cipher.setAAD(Buffer.from(context));
  const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return { ciphertext: Buffer.concat([Buffer.from([VERSION]), iv, cipher.getAuthTag(), body]), keyId: currentKekId() };
}

/** Decrypts a sealed secret; `keyId` is the id stored next to it (default: the current KEK). */
export function open(ciphertext: Uint8Array, context: string, keyId: string = currentKekId()): Buffer {
  const buf = Buffer.from(ciphertext);
  if (buf[0] !== VERSION) throw new Error('unknown secretbox version');
  // The tag length is fixed: by default Node accepts a 4-byte tag, which still verifies.
  const decipher = createDecipheriv('aes-256-gcm', kekById(keyId), buf.subarray(1, 13), { authTagLength: 16 });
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
